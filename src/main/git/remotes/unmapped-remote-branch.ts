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
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import {
  gitOptionsForWorktree,
  type GitRuntimeOptions
} from '../command-runner/git-runtime-options'
import {
  buildNarrowForkFetchRefspec,
  forkFetchExcludesBranch,
  getRemoteFetchRefspecs,
  remoteHasUrl,
  wildcardForkFetchRefspec
} from '../refs/fork-remotes/fork-remote-refspec'
import { gitWithDanglingCheckpointRefRecovery } from './dangling-checkpoint-ref-recovery'

// Listing a very large server passes the default 10 MB.
const SERVER_BRANCHES_MAX_BUFFER = 64 * 1024 * 1024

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

/** Names the records under this remote's folder that would outlive their branch, or that block `current`. */
async function readLeftoverBranches(
  runGit: GitCommandRunner,
  remoteName: string,
  rules: Map<string, string[]>,
  isLeftover: (name: string, ref: string, refs: Set<string>) => boolean
): Promise<string[]> {
  const prefix = `refs/remotes/${remoteName}/`
  const { stdout } = await runGit(['for-each-ref', '--format=%(refname)', 'refs/heads/', prefix])
  const refs = new Set(stdout.split(/\r?\n/))
  // Another remote can store its branches under this folder; this server cannot vouch for those.
  const isStoredByAnyRule = (ref: string) =>
    [...rules].some(
      ([name, specs]) =>
        (name !== remoteName && ref.startsWith(`refs/remotes/${name}/`)) ||
        sourceRefsForTarget(specs, ref).length > 0
    )
  return [...refs].flatMap((ref) => {
    const name = ref.startsWith(prefix) ? ref.slice(prefix.length) : ''
    return name && name !== 'HEAD' && isLeftover(name, ref, refs) && !isStoredByAnyRule(ref)
      ? [name]
      : []
  })
}

/** `fetch --prune` keeps records no fetch rule covers, so a deleted branch would block its name forever. */
async function pruneUnmappedBranches(
  worktreePath: string,
  options: GitRuntimeOptions,
  current: RemoteBranch | null,
  { leftovers }: { leftovers: boolean }
): Promise<void> {
  const execOptions = gitOptionsForWorktree(worktreePath, options)
  const runGit: GitCommandRunner = (args) => gitExecFileAsync(args, execOptions)
  const { rules, bases } = await readFetchRules(runGit)
  const fetchesEverything = (name: string, specs: string[]) =>
    specs.some((spec) => `+${spec.replace(/^\+/, '')}` === wildcardForkFetchRefspec(name))
  if ([...rules].every(([name, specs]) => fetchesEverything(name, specs))) {
    return
  }
  const remoteName = current?.remoteName ?? (await readFetchedRemote(runGit))
  const refspecs = rules.get(remoteName)
  if (!refspecs || fetchesEverything(remoteName, refspecs)) {
    return
  }
  const blocksCurrent = (name: string) =>
    current &&
    (current.branchName.startsWith(`${name}/`) || name.startsWith(`${current.branchName}/`))
  // Checking lists the server's branches, so skip records that a local branch or its base still uses.
  const names = await readLeftoverBranches(
    runGit,
    remoteName,
    rules,
    (name, ref, refs) =>
      name !== current?.branchName &&
      (blocksCurrent(name) || (leftovers && !refs.has(`refs/heads/${name}`) && !bases.has(ref)))
  )
  if (names.length === 0) {
    return
  }
  const { stdout } = await gitExecFileAsync(
    ['ls-remote', '--heads', '--end-of-options', remoteName],
    { ...execOptions, maxBuffer: SERVER_BRANCHES_MAX_BUFFER }
  )
  const onServer = new Set(stdout.split(/\r?\n/).map((line) => line.split('\t')[1]))
  const gone = names.filter((name) => !onServer.has(`refs/heads/${name}`))
  if (gone.length > 0) {
    await gitExecFileAsync(['update-ref', '--no-deref', '--stdin', '-z'], {
      ...execOptions,
      stdin: gone.map((name) => `delete refs/remotes/${remoteName}/${name}\0\0`).join('')
    })
  }
}

/** Git's own fetch skips an unmapped branch, so its record would stay at the last push. */
export async function refreshUnmappedBranch(
  worktreePath: string,
  options: GitRuntimeOptions,
  target?: RemoteBranch,
  { prune = false }: { prune?: boolean } = {}
): Promise<void> {
  const runGit: GitCommandRunner = (args) =>
    gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
  const branch = target ?? (await readUnmappedUpstream(runGit, worktreePath))
  // Without a target, Git already said it keeps no record; that includes a URL-valued branch remote.
  const refresh =
    branch &&
    (!target || (await isUnmappedRemoteBranch(runGit, worktreePath, branch))) &&
    !(await forkFetchExcludesBranch(runGit, worktreePath, branch.remoteName, branch.branchName))
  if (prune || refresh) {
    // A leftover `feature` record would block fetching `feature/x` below.
    await pruneUnmappedBranches(worktreePath, options, branch, { leftovers: prune })
  }
  if (!refresh) {
    return
  }
  const trackingRef = `refs/remotes/${branch.remoteName}/${branch.branchName}`
  try {
    // A wildcard could download the history of every branch that shares this prefix.
    const refspec = `+refs/heads/${branch.branchName}:${trackingRef}`
    await gitWithDanglingCheckpointRefRecovery(worktreePath, options, [
      'fetch',
      '--end-of-options',
      branch.remoteName,
      refspec
    ])
  } catch (error) {
    if (!isMissingRemoteRefGitError(error)) {
      throw error
    }
    await runGit(['update-ref', '-d', trackingRef])
  }
}
