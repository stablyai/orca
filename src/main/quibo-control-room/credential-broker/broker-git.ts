import { copyFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { TOKEN_VARIABLE, type BrokerProcesses, type ChildResult } from './broker-process'
import { BrokerRefusal, type BrokerAnswer } from './broker-request'

const WORKFLOWS = '.github/workflows'
export const WORKFLOW_REFUSAL = 'This branch changes a workflow file. A person has to push it.'

export type GitTarget = { slug: string; token: string; workspacePath: string; remote: string }

/** A name git reads as a branch and never as an option, a range or a pattern. */
export function requireBranch(name: string | null): string {
  const valid =
    name !== null && /^[^\s~^:?*[\\]+$/.test(name) && !/^[-/.]|\.\.|@\{|\/\/|\/$|\.lock$/.test(name)
  if (!valid) {
    throw new BrokerRefusal('This session has no branch of its own.')
  }
  return name
}

const printed = ({ code, stdout, stderr }: ChildResult): string => {
  const text = [stdout, stderr].filter((part) => part.trim()).join('\n')
  return code === null ? `${text}\ngit did not finish in time`.trim() : text || 'git failed'
}

/**
 * A repository of Quibo's own that borrows the workspace's objects. The credential is only ever
 * given to git here, where no hook, config, filter or address of the workspace is read.
 */
async function openIsolated(processes: BrokerProcesses, target: GitTarget) {
  const { folder, git, github } = processes
  const { workspacePath, token, slug, remote } = target
  const repository = join(folder, 'repository')
  const url = `${github}/${slug}.git`
  const protocol = new URL(github).protocol.slice(0, -1)
  const settings = [
    `core.hooksPath=${join(folder, 'no-hooks')}`,
    'core.fsmonitor=false',
    'gc.auto=0',
    'http.followRedirects=false',
    'protocol.allow=never',
    `protocol.${protocol}.allow=always`,
    'push.recurseSubmodules=no',
    'fetch.recurseSubmodules=no',
    'credential.helper=',
    `credential.${github}.helper=!f() { test "$1" = get && printf 'username=x-access-token\\npassword=%s\\n' "$${TOKEN_VARIABLE}"; }; f`
  ].flatMap((setting) => ['-c', setting])
  const quiet = ['-c', `core.hooksPath=${join(folder, 'no-hooks')}`, '-c', 'gc.auto=0']

  const inWorkspace = (...args: string[]) => git([...quiet, ...args], { cwd: workspacePath })
  const own = (...args: string[]) => git(args, { cwd: repository })
  const remotely = (...args: string[]) =>
    git([...settings, ...args], { cwd: repository, env: { [TOKEN_VARIABLE]: token } })
  const read = async (from: typeof own, ...args: string[]) => {
    const { code, stdout } = await from(...args)
    return code === 0 ? stdout.trim() : null
  }

  const objects = await read(inWorkspace, 'rev-parse', '--git-path', 'objects')
  if (!objects) {
    throw new BrokerRefusal('This workspace is not a Git repository.')
  }
  const format = (await read(inWorkspace, 'rev-parse', '--show-object-format')) ?? 'sha1'
  const made = await git([
    'init',
    '--quiet',
    '--bare',
    '--template=',
    `--object-format=${format}`,
    repository
  ])
  if (made.code !== 0) {
    throw new Error('the repository for this operation could not be made')
  }
  // Forward slashes also on Windows, where git reads this file the same way.
  const borrowed = resolve(workspacePath, objects).replaceAll('\\', '/')
  await writeFile(join(repository, 'objects', 'info', 'alternates'), `${borrowed}\n`)
  const shallow = await read(inWorkspace, 'rev-parse', '--git-path', 'shallow')
  if (shallow) {
    await copyFile(resolve(workspacePath, shallow), join(repository, 'shallow')).catch(() => {})
  }
  return {
    url,
    head: () => read(inWorkspace, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}'),
    /** What the workspace already has, so that only what is new is sent for. */
    async seed(branches: string[]) {
      const known = ['HEAD', ...branches.map((name) => `refs/remotes/${remote}/${name}`)]
      for (const [index, name] of known.entries()) {
        const commit = await read(
          inWorkspace,
          'rev-parse',
          '--verify',
          '--quiet',
          `${name}^{commit}`
        )
        if (commit) {
          await own('update-ref', `refs/quibo/seed-${index}`, commit)
        }
      }
    },
    async tips(branches: string[]): Promise<Map<string, string> | ChildResult> {
      const refs = branches.map((name) => `refs/heads/${name}`)
      const listed = await remotely('ls-remote', url, ...refs)
      return listed.code === 0
        ? new Map(
            listed.stdout
              .split(/\r?\n/)
              .map((line) => line.split('\t'))
              // ls-remote matches the end of a ref, so other refs can be listed too.
              .filter(([, ref]) => refs.includes(ref))
              .map(([commit, ref]) => [ref.slice('refs/heads/'.length), commit])
          )
        : listed
    },
    fetch: (branch: string) =>
      remotely(
        'fetch',
        '--quiet',
        '--no-tags',
        url,
        `+refs/heads/${branch}:refs/quibo/remote/${branch}`
      ),
    /** Without the credential: the workspace's own config is read here. */
    handOver: (branch: string) =>
      inWorkspace(
        'fetch',
        '--quiet',
        '--no-tags',
        '--no-write-fetch-head',
        '--no-recurse-submodules',
        '--update-shallow',
        repository,
        `+refs/quibo/remote/${branch}:refs/remotes/${remote}/${branch}`
      ),
    noteTip: (branch: string, commit: string) =>
      inWorkspace('update-ref', `refs/remotes/${remote}/${branch}`, commit),
    push: (commit: string, branch: string) =>
      remotely('push', '--porcelain', url, `${commit}:refs/heads/${branch}`),
    workflowsAt: async (commit: string | null) =>
      commit
        ? ((await read(own, 'rev-parse', '--verify', '--quiet', `${commit}:${WORKFLOWS}`)) ?? '')
        : '',
    mergeBase: (one: string, other: string) => read(own, 'merge-base', one, other)
  }
}

export async function fetchBranch(
  processes: BrokerProcesses,
  target: GitTarget,
  name: string
): Promise<BrokerAnswer> {
  const branch = requireBranch(name)
  const isolated = await openIsolated(processes, target)
  await isolated.seed([branch])
  const fetched = await isolated.fetch(branch)
  if (fetched.code !== 0) {
    return { ok: false, output: printed(fetched) }
  }
  const handed = await isolated.handOver(branch)
  return handed.code === 0 ? { ok: true, output: '' } : { ok: false, output: printed(handed) }
}

/** Never forced. Refuses, before anything is sent, a branch that changes a workflow. */
export async function pushBranch(
  processes: BrokerProcesses,
  target: GitTarget,
  own: string | null,
  baseName: string
): Promise<BrokerAnswer> {
  const branch = requireBranch(own)
  const base = requireBranch(baseName)
  if (branch === base) {
    throw new BrokerRefusal(`Quibo never pushes to ${base}.`)
  }
  const isolated = await openIsolated(processes, target)
  const head = await isolated.head()
  if (!head) {
    throw new BrokerRefusal('This branch has no commit to push.')
  }
  const tips = await isolated.tips([branch, base])
  if (!(tips instanceof Map)) {
    return { ok: false, output: printed(tips) }
  }
  const done = async (): Promise<BrokerAnswer> => {
    await isolated.noteTip(branch, head)
    return { ok: true, output: `${branch} is on GitHub at ${head}.` }
  }
  if (tips.get(branch) === head) {
    return done()
  }
  await isolated.seed([branch, base])
  for (const name of tips.keys()) {
    const fetched = await isolated.fetch(name)
    if (fetched.code !== 0) {
      return { ok: false, output: printed(fetched) }
    }
  }
  const baseTip = tips.get(base)
  const start = baseTip ? await isolated.mergeBase(head, baseTip) : null
  const workflows = await isolated.workflowsAt(head)
  const pushedByPerson = tips.has(branch)
    ? await isolated.workflowsAt(tips.get(branch) ?? null)
    : null
  if (workflows !== (await isolated.workflowsAt(start)) && workflows !== pushedByPerson) {
    throw new BrokerRefusal(WORKFLOW_REFUSAL)
  }
  const pushed = await isolated.push(head, branch)
  if (pushed.code === 0) {
    return done()
  }
  // A push can fail after GitHub took it.
  const after = await isolated.tips([branch])
  return after instanceof Map && after.get(branch) === head
    ? done()
    : { ok: false, output: printed(pushed) }
}
