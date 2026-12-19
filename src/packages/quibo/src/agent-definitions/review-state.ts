import { runProcess } from '@orca/process-host'

const TIMEOUT_MS = 10_000

export type ReviewState = {
  /** Null when the project has no default branch to compare with. */
  base: string | null
  /** Paths that are not on the default branch as they are on disk. */
  unreviewed: string[]
  /** GitHub blob links for the paths that exist on the default branch. */
  links: Record<string, string>
}

async function git(root: string, args: string[]): Promise<string | null> {
  try {
    const result = await runProcess({
      program: 'git',
      // fsmonitor is a repository setting that can name a program to run.
      args: ['--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args],
      cwd: root,
      timeoutMs: TIMEOUT_MS
    })
    return result.code === 0 && !result.timedOut ? result.stdout : null
  } catch {
    return null
  }
}

/** Keeps only owner and name, so credentials in a remote URL are dropped. */
export function githubRepository(remoteUrl: string): string | null {
  const match =
    /^(?:(?:https?|ssh):\/\/(?:[^/@]*@)?github\.com(?::\d+)?\/|(?:[^/@]*@)?github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(
      remoteUrl.trim()
    )
  return match?.[1] ?? null
}

async function defaultBranch(root: string): Promise<string | null> {
  const head = await git(root, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'])
  if (head) {
    return head.trim().replace('refs/remotes/', '')
  }
  for (const branch of ['origin/main', 'origin/master']) {
    if (await git(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/${branch}`])) {
      return branch
    }
  }
  return null
}

export async function readReviewState(
  root: string,
  paths: readonly string[]
): Promise<ReviewState> {
  const none = { base: null, unreviewed: [], links: {} }
  const base = paths.length > 0 ? await defaultBranch(root) : null
  if (!base) {
    return none
  }
  const [tracked, changed, prefix, remote] = await Promise.all([
    git(root, ['ls-tree', '-r', '-z', '--name-only', base, '--', ...paths]),
    git(root, ['diff', '--no-ext-diff', '--name-only', '--relative', '-z', base, '--', ...paths]),
    git(root, ['rev-parse', '--show-prefix']),
    git(root, ['remote', 'get-url', 'origin'])
  ])
  if (tracked === null || changed === null || prefix === null) {
    return none
  }
  const onBase = new Set(tracked.split('\0'))
  const differs = new Set(changed.split('\0'))
  const repository = remote === null ? null : githubRepository(remote)
  const blob = repository
    ? `https://github.com/${repository}/blob/${base.replace(/^origin\//, '')}/${prefix.trim()}`
    : null
  return {
    base,
    unreviewed: paths.filter((path) => !onBase.has(path) || differs.has(path)),
    links: Object.fromEntries(
      blob
        ? paths
            .filter((path) => onBase.has(path))
            .map((path) => [path, encodeURI(`${blob}${path}`).replace(/#/g, '%23')])
        : []
    )
  }
}
