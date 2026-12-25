import { sourceRefsForTarget } from '../../../shared/git/branches/git-branch-cleanup-fetch'
import {
  getConfiguredBranchRemoteUpstream,
  getGitConfigValue,
  remoteTrackingRefExists
} from '../../../shared/git/remotes/git-configured-branch-target'
import type { GitCommandRunner } from '../../../shared/git/remotes/git-effective-upstream'
import {
  isNoUpstreamError,
  isUnmappedUpstreamError
} from '../../../shared/git/remotes/git-remote-error'
import { resolveGitDefaultPushRemote } from '../../../shared/git/remotes/preferred-git-remote'
import { getGitCurrentBranchName } from '../../../shared/git/refs/git-current-branch'
import { isMissingRemoteRefGitError } from '../../../shared/git/refs/git-missing-remote-ref'
import type { GitPushTarget } from '../../../shared/worktree/types'
import {
  buildNarrowForkFetchRefspec,
  getRemoteFetchRefspecs,
  remoteHasUrl,
  wildcardForkFetchRefspec
} from '../refs/fork-remotes/fork-remote-refspec'

type RemoteBranch = Pick<GitPushTarget, 'remoteName' | 'branchName'>

/** Bare, shallow and single-branch clones fetch few branches, so Git keeps no origin/<branch> for the rest. */
export async function isUnmappedRemoteBranch(
  runGit: GitCommandRunner,
  worktreePath: string,
  { remoteName, branchName }: RemoteBranch
): Promise<boolean> {
  const refspecs = await getRemoteFetchRefspecs(runGit, worktreePath, remoteName)
  const sources = sourceRefsForTarget(refspecs, `refs/remotes/${remoteName}/${branchName}`)
  return (
    !sources.includes(`refs/heads/${branchName}`) &&
    (await remoteHasUrl(runGit, worktreePath, remoteName))
  )
}

/** Lets one push record where the branch went, without touching the user's fetch rules. */
export async function unmappedBranchPushConfigArgs(
  runGit: GitCommandRunner,
  worktreePath: string,
  remoteName: string,
  refspec: string
): Promise<string[]> {
  const branchName =
    refspec === 'HEAD'
      ? await getGitCurrentBranchName(runGit)
      : refspec.replace(/^HEAD:(?:refs\/heads\/)?/, '')
  if (
    !branchName ||
    !(await isUnmappedRemoteBranch(runGit, worktreePath, { remoteName, branchName }))
  ) {
    return []
  }
  return ['-c', `remote.${remoteName}.fetch=${buildNarrowForkFetchRefspec(remoteName, branchName)}`]
}

/** The branch the status read compares with, when this clone's own fetch leaves it out. */
async function readUnmappedUpstream(
  runGit: GitCommandRunner,
  worktreePath: string
): Promise<RemoteBranch | null> {
  try {
    await runGit(['rev-parse', '--symbolic-full-name', 'HEAD@{u}'])
    return null
  } catch (error) {
    const notStored = isUnmappedUpstreamError(error)
    const branchName =
      notStored || isNoUpstreamError(error) ? await getGitCurrentBranchName(runGit) : null
    if (!branchName) {
      return null
    }
    if (notStored) {
      return getConfiguredBranchRemoteUpstream(runGit, branchName, async () => true)
    }
    // Without an upstream, status falls back to an existing origin/<branch>.
    const origin = { remoteName: 'origin', branchName }
    return (await remoteTrackingRefExists(runGit, 'origin', branchName)) &&
      (await isUnmappedRemoteBranch(runGit, worktreePath, origin))
      ? origin
      : null
  }
}

/** Fetch rules of every remote (a bare clone's has a URL and no rule), and the bases of local branches. */
async function readFetchRules(
  runGit: GitCommandRunner
): Promise<{ rules: Map<string, string[]>; bases: Set<string> }> {
  const rules = new Map<string, string[]>()
  const bases = new Set<string>()
  const { stdout } = await runGit([
    'config',
    '--null',
    '--get-regexp',
    '^(remote\\..*\\.(url|fetch)|branch\\..*\\.base)$'
  ]).catch(() => ({ stdout: '' }))
  for (const record of stdout.split('\0')) {
    const [, remote, key, value] = /^remote\.(.*)\.(url|fetch)\n(.*)$/.exec(record) ?? []
    if (remote) {
      rules.set(remote, [...(rules.get(remote) ?? []), ...(key === 'fetch' ? [value] : [])])
    }
    const [, base] = /^branch\..*\.base\n(?:refs\/)?(?:remotes\/)?(.*)$/.exec(record) ?? []
    if (base) {
      bases.add(`refs/remotes/${base}`)
    }
  }
  return { rules, bases }
}

async function readFetchedRemote(runGit: GitCommandRunner): Promise<string> {
  const branch = await getGitCurrentBranchName(runGit)
  const remoteName = branch && (await getGitConfigValue(runGit, `branch.${branch}.remote`))
  return remoteName || resolveGitDefaultPushRemote(runGit)
}

/** `fetch --prune` keeps records no fetch rule covers, so a deleted branch would block its name forever. */
async function pruneUnmappedBranches(
  runGit: GitCommandRunner,
  current: RemoteBranch | null,
  { leftovers }: { leftovers: boolean }
): Promise<void> {
  const { rules, bases } = await readFetchRules(runGit)
  const fetchesEverything = (name: string, specs: string[]) =>
    specs.some((spec) => `+${spec.replace(/^\+/, '')}` === wildcardForkFetchRefspec(name))
  if ([...rules].every(([name, specs]) => fetchesEverything(name, specs))) {
    return
  }
  const remoteName = current?.remoteName ?? (await readFetchedRemote(runGit))
  const refspecs = rules.get(remoteName)
  const wildcard = wildcardForkFetchRefspec(remoteName)
  if (!refspecs || fetchesEverything(remoteName, refspecs)) {
    return
  }
  const prefix = `refs/remotes/${remoteName}/`
  // A wildcard prune would also delete live refs that another remote stores under this folder.
  const sharesFolder = [...rules].some(
    ([name, specs]) =>
      name !== remoteName &&
      (name.startsWith(`${remoteName}/`) ||
        specs.some((spec) => {
          const [folder, ...rest] = (spec.split(':')[1] ?? '').split('*')
          return folder.startsWith(prefix) || (rest.length > 0 && prefix.startsWith(folder))
        }))
  )
  if (sharesFolder) {
    return
  }
  const { stdout } = await runGit(['for-each-ref', '--format=%(refname)', 'refs/heads/', prefix])
  const refs = new Set(stdout.split(/\r?\n/))
  const blocksCurrent = (name: string) =>
    current &&
    (current.branchName.startsWith(`${name}/`) || name.startsWith(`${current.branchName}/`))
  // Pruning lists every ref on the server, so skip records that a local branch or its base still uses.
  const hasLeftoverRef = [...refs].some((ref) => {
    const name = ref.startsWith(prefix) ? ref.slice(prefix.length) : ''
    return (
      name &&
      name !== 'HEAD' &&
      name !== current?.branchName &&
      (blocksCurrent(name) || (leftovers && !refs.has(`refs/heads/${name}`) && !bases.has(ref))) &&
      sourceRefsForTarget(refspecs, ref).length === 0
    )
  })
  if (hasLeftoverRef) {
    const pruneArgs = ['remote', 'prune', '--end-of-options', remoteName]
    await runGit(['-c', `remote.${remoteName}.fetch=${wildcard}`, ...pruneArgs])
  }
}

/** Git's own fetch skips an unmapped branch, so its record would stay at the last push. */
export async function refreshUnmappedBranch(
  runGit: GitCommandRunner,
  worktreePath: string,
  target?: RemoteBranch,
  { prune = false }: { prune?: boolean } = {}
): Promise<void> {
  const branch = target ?? (await readUnmappedUpstream(runGit, worktreePath))
  // Without a target, Git already said it keeps no record; that includes a URL-valued branch remote.
  const refresh =
    branch && (!target || (await isUnmappedRemoteBranch(runGit, worktreePath, branch)))
  if (prune || refresh) {
    // A leftover `feature` record would block fetching `feature/x` below.
    await pruneUnmappedBranches(runGit, branch, { leftovers: prune })
  }
  if (!refresh) {
    return
  }
  const trackingRef = `refs/remotes/${branch.remoteName}/${branch.branchName}`
  try {
    // A wildcard could download the history of every branch that shares this prefix.
    const refspec = `+refs/heads/${branch.branchName}:${trackingRef}`
    await runGit(['fetch', '--end-of-options', branch.remoteName, refspec])
  } catch (error) {
    if (!isMissingRemoteRefGitError(error)) {
      throw error
    }
    await runGit(['update-ref', '-d', trackingRef])
  }
}
