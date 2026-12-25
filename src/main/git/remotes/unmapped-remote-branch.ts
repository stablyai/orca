import { sourceRefsForTarget } from '../../../shared/git/branches/git-branch-cleanup-fetch'
import { getGitConfigValue } from '../../../shared/git/remotes/git-configured-branch-target'
import type { GitCommandRunner } from '../../../shared/git/remotes/git-effective-upstream'
import { isUnmappedUpstreamError } from '../../../shared/git/remotes/git-remote-error'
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

async function readUnmappedUpstream(runGit: GitCommandRunner): Promise<RemoteBranch | null> {
  try {
    await runGit(['rev-parse', '--symbolic-full-name', 'HEAD@{u}'])
    return null
  } catch (error) {
    const branch = isUnmappedUpstreamError(error) ? await getGitCurrentBranchName(runGit) : null
    const remoteName = branch && (await getGitConfigValue(runGit, `branch.${branch}.remote`))
    const mergeRef = branch && (await getGitConfigValue(runGit, `branch.${branch}.merge`))
    return remoteName && mergeRef?.startsWith('refs/heads/')
      ? { remoteName, branchName: mergeRef.slice('refs/heads/'.length) }
      : null
  }
}

/** Fetch rules of every remote; a bare clone's remote has a URL and no rule. */
async function readFetchRules(runGit: GitCommandRunner): Promise<Map<string, string[]>> {
  const rules = new Map<string, string[]>()
  const { stdout } = await runGit([
    'config',
    '--null',
    '--get-regexp',
    '^remote\\..*\\.(url|fetch)$'
  ]).catch(() => ({ stdout: '' }))
  for (const record of stdout.split('\0')) {
    const [, remote, key, value] = /^remote\.(.*)\.(url|fetch)\n(.*)$/.exec(record) ?? []
    if (remote) {
      rules.set(remote, [...(rules.get(remote) ?? []), ...(key === 'fetch' ? [value] : [])])
    }
  }
  return rules
}

async function readFetchedRemote(runGit: GitCommandRunner): Promise<string> {
  const branch = await getGitCurrentBranchName(runGit)
  const remoteName = branch && (await getGitConfigValue(runGit, `branch.${branch}.remote`))
  return remoteName || resolveGitDefaultPushRemote(runGit)
}

/** `fetch --prune` keeps records no fetch rule covers, so a deleted branch would block its name forever. */
async function pruneUnmappedBranches(
  runGit: GitCommandRunner,
  current: RemoteBranch | null
): Promise<void> {
  const rules = await readFetchRules(runGit)
  if ([...rules].every(([name, specs]) => specs.includes(wildcardForkFetchRefspec(name)))) {
    return
  }
  const remoteName = current?.remoteName ?? (await readFetchedRemote(runGit))
  const refspecs = rules.get(remoteName)
  const wildcard = wildcardForkFetchRefspec(remoteName)
  if (!refspecs || refspecs.includes(wildcard)) {
    return
  }
  const prefix = `refs/remotes/${remoteName}/`
  const { stdout } = await runGit(['for-each-ref', '--format=%(refname)', prefix])
  const hasUnmappedRef = stdout
    .split(/\r?\n/)
    .some(
      (ref) =>
        ref &&
        ref !== `${prefix}HEAD` &&
        ref !== `${prefix}${current?.branchName}` &&
        sourceRefsForTarget(refspecs, ref).length === 0
    )
  if (hasUnmappedRef) {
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
  const branch = target ?? (await readUnmappedUpstream(runGit))
  if (prune) {
    // A leftover `feature` record would block fetching `feature/x` below.
    await pruneUnmappedBranches(runGit, branch)
  }
  if (!branch || !(await isUnmappedRemoteBranch(runGit, worktreePath, branch))) {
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
