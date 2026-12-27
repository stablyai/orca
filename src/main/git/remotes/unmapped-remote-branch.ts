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

// Listing the branches of a very large repo passes the default 10 MB.
const BRANCH_LIST_MAX_BUFFER = 64 * 1024 * 1024
// Windows limits a command line to 32 KB.
const MAX_NAMED_SERVER_BRANCHES = 100

type RemoteBranch = Pick<GitPushTarget, 'remoteName' | 'branchName'>

type ExecOptions = ReturnType<typeof gitOptionsForWorktree>

type FetchConfig = {
  rules: Map<string, string[]>
  /** Branches Orca recorded; a clone can hold other refs beside them, such as origin/pr/7. */
  recorded: Map<string, Set<string>>
  bases: Set<string>
}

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

/** The pushed branch, when Git would keep no record of it. */
export async function readUnmappedPushBranch(
  runGit: GitCommandRunner,
  worktreePath: string,
  remoteName: string,
  refspec: string
): Promise<RemoteBranch | null> {
  const branchName =
    refspec === 'HEAD'
      ? await getGitCurrentBranchName(runGit)
      : refspec.replace(/^HEAD:(?:refs\/heads\/)?/, '')
  if (
    !branchName ||
    !(await isUnmappedRemoteBranch(runGit, worktreePath, { remoteName, branchName })) ||
    !canRecordBranch((await readFetchConfig(runGit)).rules, { remoteName, branchName })
  ) {
    return null
  }
  return { remoteName, branchName }
}

/** Lets one push record where the branch went, without touching the user's fetch rules. */
export function unmappedBranchPushConfigArgs({ remoteName, branchName }: RemoteBranch): string[] {
  return ['-c', `remote.${remoteName}.fetch=${buildNarrowForkFetchRefspec(remoteName, branchName)}`]
}

export async function rememberRecordedBranch(
  runGit: GitCommandRunner,
  { remoteName, branchName }: RemoteBranch,
  config?: FetchConfig
): Promise<void> {
  const { recorded } = config ?? (await readFetchConfig(runGit))
  if (!recorded.get(remoteName)?.has(branchName)) {
    // Without this note the record only outlives its branch, so a locked config must not fail the push.
    await runGit(['config', '--add', `remote.${remoteName}.orca-recorded`, branchName]).catch(
      () => {}
    )
  }
}

async function forgetRecordedBranches(
  runGit: GitCommandRunner,
  { recorded }: FetchConfig,
  remoteName: string,
  names: string[]
): Promise<void> {
  for (const name of names) {
    recorded.get(remoteName)?.delete(name)
  }
  if (names.length > 0) {
    const pattern = names.map((name) => name.replace(/[.+(){}|$]/g, '\\$&')).join('|')
    await runGit([
      'config',
      '--unset-all',
      `remote.${remoteName}.orca-recorded`,
      `^(${pattern})$`
    ]).catch(() => {})
  }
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
export async function readFetchConfig(runGit: GitCommandRunner): Promise<FetchConfig> {
  const rules = new Map<string, string[]>()
  const recorded = new Map<string, Set<string>>()
  const bases = new Set<string>()
  const { stdout } = await runGit([
    'config',
    '--null',
    '--get-regexp',
    '^(remote\\..*\\.(url|fetch|orca-recorded)|branch\\..*\\.base)$'
  ]).catch(() => ({ stdout: '' }))
  for (const record of stdout.split('\0')) {
    const [, remote, key, value] =
      /^remote\.(.*)\.(url|fetch|orca-recorded)\n(.*)$/.exec(record) ?? []
    if (key === 'orca-recorded') {
      recorded.set(remote, (recorded.get(remote) ?? new Set()).add(value))
    } else if (remote) {
      rules.set(remote, [...(rules.get(remote) ?? []), ...(key === 'fetch' ? [value] : [])])
    }
    const [, base] = /^branch\..*\.base\n(?:refs\/)?(?:remotes\/)?(.*)$/.exec(record) ?? []
    if (base) {
      bases.add(`refs/remotes/${base}`)
    }
  }
  return { rules, recorded, bases }
}

/** Another remote can store its branches under this folder, and a rule can store them under another name. */
export function isStoredByAnyRule(
  rules: Map<string, string[]>,
  remoteName: string,
  ref: string,
  ownSource?: string
): boolean {
  return [...rules].some(
    ([name, specs]) =>
      (name !== remoteName && ref.startsWith(`refs/remotes/${name}/`)) ||
      sourceRefsForTarget(specs, ref).some((source) => name !== remoteName || source !== ownSource)
  )
}

/** False when origin/<branch> already holds a different branch, such as release/<branch>. */
function canRecordBranch(
  rules: Map<string, string[]>,
  { remoteName, branchName }: RemoteBranch
): boolean {
  const ref = `refs/remotes/${remoteName}/${branchName}`
  return (
    rules.has(remoteName) && !isStoredByAnyRule(rules, remoteName, ref, `refs/heads/${branchName}`)
  )
}

async function readFetchedRemote(runGit: GitCommandRunner): Promise<string> {
  const branch = await getGitCurrentBranchName(runGit)
  const remoteName = branch && (await getGitConfigValue(runGit, `branch.${branch}.remote`))
  return remoteName || resolveGitDefaultPushRemote(runGit)
}

async function readExistingRefs(refs: string[], execOptions: ExecOptions): Promise<Set<string>> {
  if (refs.length === 0) {
    return new Set()
  }
  const { stdout } = await gitExecFileAsync(['cat-file', '--batch-check=%(objectname)'], {
    ...execOptions,
    stdin: `${refs.join('\n')}\n`
  })
  const lines = stdout.split(/\r?\n/)
  return new Set(refs.filter((_, index) => !lines[index]?.endsWith(' missing')))
}

/** Git cannot store `feature` beside `feature/x`, so a record of either blocks the other. */
async function readBlockingBranches(
  { remoteName, branchName }: RemoteBranch,
  execOptions: ExecOptions
): Promise<string[]> {
  const prefix = `refs/remotes/${remoteName}/`
  const parts = branchName.split('/')
  // origin/HEAD is the default-branch alias, not a record.
  const parents = parts
    .slice(1)
    .map((_, index) => parts.slice(0, index + 1).join('/'))
    .filter((name) => name !== 'HEAD')
  const refs = [branchName, ...parents].map((name) => `${prefix}${name}`)
  const existing = await readExistingRefs(refs, execOptions)
  if (existing.has(refs[0])) {
    return []
  }
  const { stdout } = await gitExecFileAsync(
    ['for-each-ref', '--format=%(refname)', `${refs[0]}/`],
    { ...execOptions, maxBuffer: BRANCH_LIST_MAX_BUFFER }
  )
  return [...existing, ...stdout.split(/\r?\n/).filter(Boolean)].map((ref) =>
    ref.slice(prefix.length)
  )
}

/** Names the branches Orca recorded that no local branch or its base still uses. */
async function readLeftoverBranches(
  runGit: GitCommandRunner,
  remoteName: string,
  config: FetchConfig,
  execOptions: ExecOptions
): Promise<string[]> {
  const names = [...(config.recorded.get(remoteName) ?? [])]
  const trackingRef = (name: string) => `refs/remotes/${remoteName}/${name}`
  const existing = await readExistingRefs(
    names.flatMap((name) => [trackingRef(name), `refs/heads/${name}`]),
    execOptions
  )
  await forgetRecordedBranches(
    runGit,
    config,
    remoteName,
    names.filter((name) => !existing.has(trackingRef(name)))
  )
  return names.filter(
    (name) =>
      existing.has(trackingRef(name)) &&
      !existing.has(`refs/heads/${name}`) &&
      !config.bases.has(trackingRef(name))
  )
}

/** `fetch --prune` keeps records no fetch rule covers, so a deleted branch would block its name forever. */
async function pruneUnmappedBranches(
  runGit: GitCommandRunner,
  remoteName: string,
  config: FetchConfig,
  execOptions: ExecOptions,
  { current, leftovers }: { current: RemoteBranch | null; leftovers: boolean }
): Promise<void> {
  const { rules } = config
  const fetchesEverything = rules
    .get(remoteName)
    ?.some((spec) => `+${spec.replace(/^\+/, '')}` === wildcardForkFetchRefspec(remoteName))
  if (!rules.has(remoteName) || fetchesEverything) {
    return
  }
  const blocking = current ? await readBlockingBranches(current, execOptions) : []
  const unused = leftovers
    ? await readLeftoverBranches(runGit, remoteName, config, execOptions)
    : []
  const names = [...new Set([...blocking, ...unused])].filter(
    (name) => name !== current?.branchName
  )
  if (names.length === 0) {
    return
  }
  const wanted = current ? [current.branchName, ...names] : names
  const listed = wanted.length <= MAX_NAMED_SERVER_BRANCHES ? wanted : []
  const { stdout } = await gitExecFileAsync(
    [
      'ls-remote',
      '--heads',
      '--end-of-options',
      remoteName,
      ...listed.map((name) => `refs/heads/${name}`)
    ],
    { ...execOptions, maxBuffer: BRANCH_LIST_MAX_BUFFER }
  )
  const onServer = new Set(stdout.split(/\r?\n/).map((line) => line.split('\t')[1]))
  // A record blocks nothing while the server has no branch to store in its place.
  const makeRoom = current && onServer.has(`refs/heads/${current.branchName}`)
  const gone = (makeRoom ? names : unused).filter(
    (name) =>
      name !== current?.branchName &&
      !onServer.has(`refs/heads/${name}`) &&
      !isStoredByAnyRule(rules, remoteName, `refs/remotes/${remoteName}/${name}`)
  )
  if (gone.length > 0) {
    await gitExecFileAsync(['update-ref', '--no-deref', '--stdin', '-z'], {
      ...execOptions,
      stdin: gone.map((name) => `delete refs/remotes/${remoteName}/${name}\0\0`).join('')
    })
    const recorded = config.recorded.get(remoteName)
    await forgetRecordedBranches(
      runGit,
      config,
      remoteName,
      gone.filter((name) => recorded?.has(name))
    )
  }
}

/** Git's own fetch skips an unmapped branch, so its record would stay at the last push. */
export async function refreshUnmappedBranch(
  worktreePath: string,
  options: GitRuntimeOptions,
  target?: RemoteBranch,
  { prune = false }: { prune?: boolean } = {}
): Promise<void> {
  const execOptions = gitOptionsForWorktree(worktreePath, options)
  const runGit: GitCommandRunner = (args) => gitExecFileAsync(args, execOptions)
  const branch = target ?? (await readUnmappedUpstream(runGit, worktreePath))
  if (!prune && !branch) {
    return
  }
  const config = await readFetchConfig(runGit)
  // Without a target, Git already said it keeps no record; that includes a URL-valued branch remote.
  const current =
    branch &&
    (!target || (await isUnmappedRemoteBranch(runGit, worktreePath, branch))) &&
    canRecordBranch(config.rules, branch) &&
    !(await forkFetchExcludesBranch(runGit, worktreePath, branch.remoteName, branch.branchName))
      ? branch
      : null
  if (current || (prune && config.recorded.size > 0)) {
    const remoteName = branch?.remoteName ?? (await readFetchedRemote(runGit))
    await pruneUnmappedBranches(runGit, remoteName, config, execOptions, {
      current,
      leftovers: prune
    })
  }
  if (!current) {
    return
  }
  const { remoteName, branchName } = current
  const trackingRef = `refs/remotes/${remoteName}/${branchName}`
  try {
    // A wildcard could download the history of every branch that shares this prefix.
    const refspec = `+refs/heads/${branchName}:${trackingRef}`
    await gitWithDanglingCheckpointRefRecovery(worktreePath, options, [
      'fetch',
      '--end-of-options',
      remoteName,
      refspec
    ])
    await rememberRecordedBranch(runGit, current, config)
  } catch (error) {
    if (!isMissingRemoteRefGitError(error)) {
      throw error
    }
    // The user may have fetched this ref from elsewhere, such as refs/pull/7/head.
    if (config.recorded.get(remoteName)?.has(branchName)) {
      await runGit(['update-ref', '-d', trackingRef])
      await forgetRecordedBranches(runGit, config, remoteName, [branchName])
    }
  }
}
