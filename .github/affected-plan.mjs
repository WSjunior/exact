// The jobs of the `affected` workflow: one per command `scripts/affected.mjs` prints for the checked-out branch, each
// with the steps the async lane (`scripts/async.mjs`) runs before it and the variables it runs it with. Run from the
// root of the branch's checkout: `bun <this file> [<id>…]`; it prints the jobs as JSON, only those named when given.
import { basename, dirname, resolve } from 'node:path';

const root = process.cwd();
const { Graph, LANE_DISTS, Repo, changedSince, commands, select, suites } = await import(resolve(root, 'scripts/affected.mjs'));
const { extraChecks, prepareCheck } = await import(resolve(root, 'scripts/async.mjs'));

const changed = changedSince();
const repo = new Repo(root, { also: changed });
const selected = select(new Graph(repo), changed, suites(repo));

// The lane's prepare step builds the web dists into its worktree's state directory; a glue or test step reads them.
const dists = resolve(root, '..', `${basename(root)}-async`, 'target/async/dists');
const distsOf = step => LANE_DISTS.filter(d => d.steps.includes(step)).map(d => `${d.name}=${resolve(dists, d.dist)}`);
const prepare = [prepareCheck[1], ...prepareCheck[2]];

const HOSTS = { web: 'linux', linux: 'linux', macos: 'macos', ios: 'macos', android: 'android', windows: 'windows' };
const APPLE = /host\/apple\/build\.mjs|smoke-touch\.mjs|bench\/scroll-render|apple-ios/;

const jobs = commands(selected).map((cmd, i) => {
  let os = APPLE.test(cmd.join(' ')) ? 'macos' : 'linux', before = [], env = [];
  if (cmd[1] === 'scripts/agent.mjs') {
    os = HOSTS[cmd[2]];
    const hit = selected.find(({ suite: s }) => s.kind === 'app' && s.host === cmd[2] && s.app === cmd[4]);
    before = extraChecks([hit], [], repo).filter(([name]) => name.startsWith('build-')).map(([, c, args]) => [c, ...args]);
    // A drive refuses a Linux host a bare `cargo build` made: it wants build-linux.mjs's receipt and the shells and
    // locks that script generates first (agent-build.mjs `linuxRebuild`). The lane's machine has them from earlier runs.
    if (cmd[2] === 'linux') before = [['bun', 'scripts/build-linux.mjs', cmd[4]]];
  } else if (cmd[0] === 'sh' && / -p (\S+)-linux /.test(cmd[2] ?? '')) {
    // A parity smoke builds its Linux host with cargo and drives it: generate its shells and receipt first, as above.
    before = [['bun', 'scripts/build-linux.mjs', cmd[2].match(/ -p (\S+)-linux /)[1]]];
  } else if (cmd[0] === 'bun' && cmd[1] === 'test') {
    before = [prepare];
    env = ['EXACT_REQUIRED=1', ...distsOf('glue')];
  } else if (cmd[0] === 'cargo' && cmd[1] === 'test' && !cmd.includes('--manifest-path')) {
    before = [prepare];
    env = ['EXACT_REQUIRED=1', ...distsOf('test')];
  }
  const run = env.length ? ['env', ...env, ...cmd] : cmd;
  // Paths the planner's runner resolved are written relative to the checkout's parent, which each job puts back
  // (a macOS runner's is not the Linux one's).
  const steps = JSON.stringify([...before, run]).replaceAll(dirname(root), '@WORK@');
  return { id: String(i + 1).padStart(3, '0'), os, name: cmd.join(' ').slice(0, 100), steps };
});
const only = process.argv.slice(2).join(' ').split(/[\s,]+/).filter(Boolean);
console.log(JSON.stringify(only.length ? jobs.filter(j => only.includes(j.id)) : jobs));
