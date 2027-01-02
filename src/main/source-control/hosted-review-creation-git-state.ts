import {
  hostedReviewBaseNeedsRemoteNames,
  isRemoteHeadRef,
  normalizeHostedReviewBaseRef,
  normalizeHostedReviewHeadRef
} from '#shared/source-control/hosted-review/hosted-review-refs'
import {
  deriveOriginStandInRemoteName,
  isSameCloneRemote
} from '#shared/git/remotes/git-remote-identity'
import { parseGitRemoteFetchUrls } from '#shared/git/remotes/git-remote-url-index'
import { isSafeGitRefName } from '#shared/git/status/git-status-upstream-ref'
import type { BaseRefSearchResult } from '#shared/repository/repo-types'
import type { GitUpstreamStatus } from '#shared/git/status/git-status-types'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { isShowRefNoMatchError } from '#shared/git/refs/git-show-ref-no-match'
import {
  probeExactRefsViaForEachRef,
  probeFirstExactRef
} from '../git/refs/resolution/exact-ref-probe'
import {
  resolveConfiguredRemoteBranchName,
  resolveLocalBranchName
} from '../git/refs/snapshot/branch-ref-snapshot-data'
import {
  parsePorcelainV1Records,
  type PorcelainV1Record
} from '../git/source-control/status/porcelain-v1-records'
import { listUntrackedDirectoryFiles } from '../git/source-control/status/status-untracked-directories'
import {
  readRecordedDefaultBaseRefViaExec,
  readUnrecordedDefaultBranchViaExec
} from '#shared/git/refs/git-default-base-ref'
import { readCachedRemoteVerbose } from '../git/remotes/remote-verbose-cache'
import { isUnmappedRemoteBranch } from '../git/remotes/unmapped-remote-branch'
import { getUpstreamStatus } from '../git/source-control/upstream/upstream'
import {
  findExistingWorktreeSymlinkPaths,
  getSafeRelativePath
} from '../git/worktrees/content-paths/worktree-symlink-detection'
import { isAtOrInsideLink } from '#shared/git/paths/git-shared-link-rows'
import { requireReachableGitRoute } from '../providers/execution-host-provider-dispatch'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from './hosted-review-git-options'
import { iterateLines } from '#shared/text/line-iteration'

export function stripRefPrefix(ref: string): string {
  return normalizeHostedReviewHeadRef(ref)
}

export function hostedReviewExecutionContext(
  options: HostedReviewExecutionOptions = {}
): HostedReviewExecutionOptions {
  const localGitExecOptions = getHostedReviewLocalGitOptions(options)
  return Object.keys(localGitExecOptions).length > 0 ? { localGitExecOptions } : {}
}

const MAX_REMOTE_REF_OUTPUT_BYTES = 10 * 1024 * 1024

type HostedReviewGitRunOptions = { maxBuffer?: number; timeoutMs?: number }
type HostedReviewGitRun = (
  argv: string[],
  options?: HostedReviewGitRunOptions
) => Promise<{ stdout: string }>

function parseSuffixRemoteRefs(
  output: string,
  base: string,
  remotes: ReadonlySet<string>,
  allowRemoteShorthand: boolean
): string[] {
  const refs = new Set<string>()
  for (const line of iterateLines(output)) {
    const separator = line.indexOf(' ')
    if (separator === -1) {
      continue
    }
    const fullRef = line.slice(separator + 1).trim()
    if (!fullRef.startsWith('refs/remotes/') || !isSafeGitRefName(fullRef)) {
      continue
    }
    const shortRef = fullRef.slice('refs/remotes/'.length)
    if (!shortRef.includes('/')) {
      continue
    }
    // show-ref suffixes cross slashes; require exactly one remote segment so origin/feature/main cannot prove main exists.
    const isSingleRemoteSegmentMatch =
      shortRef.endsWith(`/${base}`) && shortRef.split('/').length === base.split('/').length + 1
    if (
      isRemoteHeadRef(shortRef, remotes) ||
      // Bare HEAD names the remote symbolic slot, never feature/HEAD.
      (base === 'HEAD' && shortRef.endsWith('/HEAD')) ||
      (!isSingleRemoteSegmentMatch && !(allowRemoteShorthand && shortRef === base)) ||
      (!allowRemoteShorthand && resolveLocalBranchName(fullRef, '', remotes) !== base)
    ) {
      continue
    }
    refs.add(shortRef)
    // Two refs establish ambiguity; retaining more wastes memory.
    if (refs.size >= 2) {
      break
    }
  }
  return [...refs]
}

async function listSuffixRemoteBaseRefs(
  run: HostedReviewGitRun,
  base: string,
  remotes: ReadonlySet<string>,
  allowRemoteShorthand: boolean
): Promise<{ refs: string[]; unknown: boolean }> {
  try {
    const { stdout } = await run(['show-ref', '--', base], {
      maxBuffer: MAX_REMOTE_REF_OUTPUT_BYTES
    })
    return {
      refs: parseSuffixRemoteRefs(stdout, base, remotes, allowRemoteShorthand),
      unknown: false
    }
  } catch (error) {
    // Pattern queries exit 1 on no match; overflow/repository/transport failures remain inconclusive and preserve the candidate.
    return isShowRefNoMatchError(error) ? { refs: [], unknown: false } : { refs: [], unknown: true }
  }
}

/** Require an explicit local route: nullable connectionId conflates local, unresolved and remote-host ownership. */
async function runGitForHostedReview(
  repoPath: string,
  args: string[],
  executionHostId: ExecutionHostId,
  options: HostedReviewExecutionOptions = {},
  commandOptions: HostedReviewGitRunOptions = {}
): Promise<{ stdout: string; stderr?: string }> {
  requireReachableGitRoute(executionHostId)
  return gitExecFileAsync(args, {
    cwd: repoPath,
    ...getHostedReviewLocalGitOptions(options),
    ...(commandOptions.maxBuffer === undefined ? {} : { maxBuffer: commandOptions.maxBuffer }),
    ...(commandOptions.timeoutMs === undefined ? {} : { timeout: commandOptions.timeoutMs })
  })
}

export async function getDefaultBaseRef(
  repoPath: string,
  executionHostId: ExecutionHostId,
  options: HostedReviewExecutionOptions & {
    branch: string
    savedBases?: readonly (string | undefined)[]
  }
): Promise<BaseRefSearchResult | null> {
  const run: HostedReviewGitRun = (argv, commandOptions) =>
    runGitForHostedReview(repoPath, argv, executionHostId, options, commandOptions)
  const saved = options.savedBases?.map((ref) => ref?.trim() ?? '').filter(Boolean)
  if (saved?.length) {
    try {
      requireReachableGitRoute(executionHostId)
      const remotes = await readCachedRemoteVerbose(
        repoPath,
        getHostedReviewLocalGitOptions(options)
      )
      const base = await savedReviewBase(run, saved, stripRefPrefix(options.branch), remotes)
      if (base) {
        return base
      }
    } catch {
      // Keep review status available, but don't suggest a different base on a failed read.
      return null
    }
  }
  try {
    const recorded = await readRecordedDefaultBaseRefViaExec(run)
    const refName = recorded ?? (await readUnrecordedDefaultBranchViaExec(run))
    const localBranchName = refName ? normalizeHostedReviewBaseRef(refName) : ''
    // A guess that names the reviewed branch itself is no base for it.
    return refName && (recorded || localBranchName !== stripRefPrefix(options.branch))
      ? { refName, localBranchName }
      : null
  } catch {
    return null
  }
}

async function savedReviewBase(
  run: HostedReviewGitRun,
  saved: string[],
  head: string,
  remotes: string
): Promise<BaseRefSearchResult | null> {
  const urls = parseGitRemoteFetchUrls(remotes)
  const names = new Set(urls.keys())
  const primary = deriveOriginStandInRemoteName(remotes) ?? 'origin'
  const onTarget = async (branch: string) => {
    const tracking = `refs/remotes/${primary}/${branch}`
    if (
      branch === 'HEAD' ||
      !isSafeGitRefName(tracking) ||
      resolveConfiguredRemoteBranchName(tracking, names) !== branch
    ) {
      return null
    }
    const { foundRef, unknown } = await probeFirstExactRef(run, [tracking])
    if (unknown) {
      throw new Error('Could not verify the saved review base')
    }
    return foundRef
      ? { refName: primary === 'origin' ? `origin/${branch}` : foundRef, localBranchName: branch }
      : null
  }
  for (const ref of saved) {
    const full = ref.startsWith('refs/') ? ref : `refs/remotes/${ref}`
    const tracked = resolveConfiguredRemoteBranchName(full, names)
    const bare = normalizeHostedReviewBaseRef(ref)
    // The picker saves bare names, even if their first segment also names a remote.
    if (tracked && bare === ref && !ref.startsWith('refs/')) {
      if (ref === head) {
        continue
      }
      const literal = await onTarget(ref)
      if (literal) {
        return literal
      }
    }
    const branch = tracked ?? bare
    if (!tracked && !ref.startsWith('refs/heads/') && branch !== ref) {
      return null
    }
    // As on desktop, only a self base defers to the project setting.
    if (branch === head) {
      continue
    }
    // A branch on a different fork must not silently select the same name on the review's repository.
    if (tracked) {
      const remote = full.slice('refs/remotes/'.length, -tracked.length - 1)
      const source = urls.get(remote)
      const target = urls.get(primary)
      if (!source || !target || (source !== target && !isSameCloneRemote(source, target))) {
        return null
      }
    }
    return onTarget(branch)
  }
  return null
}

async function readHostedReviewRemoteNames(run: HostedReviewGitRun): Promise<Set<string>> {
  try {
    const { stdout } = await run(['remote'])
    return new Set(
      stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
    )
  } catch {
    return new Set()
  }
}

function resolveTrackingBaseRef(candidate: string, remotes: ReadonlySet<string>): string {
  if (!hostedReviewBaseNeedsRemoteNames(candidate)) {
    return candidate
  }
  const branch = resolveConfiguredRemoteBranchName(candidate, remotes)
  return branch ? `refs/heads/${branch}` : candidate
}

export async function resolveHostedReviewTrackingBaseRef(
  candidate: string,
  repoPath: string,
  executionHostId: ExecutionHostId,
  options: HostedReviewExecutionOptions
): Promise<string> {
  const ref = candidate.trim()
  if (!hostedReviewBaseNeedsRemoteNames(ref)) {
    return ref
  }
  const remotes = await readHostedReviewRemoteNames((argv) =>
    runGitForHostedReview(repoPath, argv, executionHostId, options)
  )
  return resolveTrackingBaseRef(ref, remotes)
}

export type HostedReviewBaseProbe = { ref: string; onRemote: boolean | 'unknown' }

/** Resolve the selector and check tracking refs on the executing host without contacting the remote. */
export async function probeHostedReviewBaseRef(
  candidate: string,
  repoPath: string,
  executionHostId: ExecutionHostId,
  options: HostedReviewExecutionOptions = {}
): Promise<HostedReviewBaseProbe> {
  const normalized = normalizeHostedReviewBaseRef(candidate)
  // Validate ref syntax before deriving any Git patterns.
  if (!normalized || !isSafeGitRefName(`refs/remotes/${normalized}`)) {
    return { ref: candidate, onRemote: false }
  }
  const run: HostedReviewGitRun = (argv, commandOptions) =>
    runGitForHostedReview(repoPath, argv, executionHostId, options, commandOptions)
  const configuredRemotes = await readHostedReviewRemoteNames(run)
  const baseRef = resolveTrackingBaseRef(candidate, configuredRemotes)
  const base = normalizeHostedReviewBaseRef(baseRef)
  const allowRemoteShorthand = candidate === base

  try {
    // Probe conventional names too for stale origin/upstream refs after remote removal.
    const remoteNames = new Set(['origin', 'upstream', ...configuredRemotes])
    const candidateRefs = new Set<string>()
    if (allowRemoteShorthand && base.includes('/')) {
      // A raw short selector may name a tracking ref, including one from a removed remote.
      candidateRefs.add(`refs/remotes/${base}`)
    }
    for (const remote of remoteNames) {
      const ref = `refs/remotes/${remote}/${base}`
      if (
        isSafeGitRefName(ref) &&
        (allowRemoteShorthand || resolveLocalBranchName(ref, '', configuredRemotes) === base)
      ) {
        candidateRefs.add(ref)
      }
    }
    const exactResult = await probeExactRefsViaForEachRef(run, [...candidateRefs], {
      maxBuffer: MAX_REMOTE_REF_OUTPUT_BYTES
    })
    if (exactResult.presentRefs.length > 0 || exactResult.unknownRefs.length > 0) {
      return { ref: baseRef, onRemote: true }
    }
    // Preserve stale-remote suffix matching with a 10MiB bound after cheap exact probes.
    const suffixResult = await listSuffixRemoteBaseRefs(
      run,
      base,
      configuredRemotes,
      allowRemoteShorthand
    )
    if (suffixResult.refs.length > 0 || suffixResult.unknown) {
      return { ref: baseRef, onRemote: true }
    }
    // A clone that does not fetch the base has no record of it either way.
    const unmapped = await isUnmappedRemoteBranch((argv) => run(argv), repoPath, {
      remoteName: 'origin',
      branchName: base
    })
    return { ref: baseRef, onRemote: unmapped ? 'unknown' : false }
  } catch {
    return { ref: baseRef, onRemote: true }
  }
}

export async function getCurrentBranchAndHead(
  repoPath: string,
  executionHostId: ExecutionHostId,
  options: HostedReviewExecutionOptions = {}
): Promise<{ branch: string; headOid: string | null }> {
  // One process: the first HEAD prints the commit, the second the full ref (--abbrev-ref
  // prints heads/<name> when a tag shares the branch name).
  const { stdout } = await runGitForHostedReview(
    repoPath,
    ['rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD'],
    executionHostId,
    options
  )
  const [headOid = '', branch = ''] = stdout.trim().split(/\r?\n/)
  return { branch: stripRefPrefix(branch.trim()), headOid: headOid.trim() || null }
}

export async function hasUncommittedChanges(
  repoPath: string,
  executionHostId: ExecutionHostId,
  options: HostedReviewExecutionOptions = {}
): Promise<boolean> {
  requireReachableGitRoute(executionHostId)
  // NUL-delimited raw paths keep Git quoting from defeating shared-link matching.
  const { stdout } = await gitExecFileAsync(['status', '--porcelain', '-z', '--no-renames'], {
    cwd: repoPath,
    ...getHostedReviewLocalGitOptions(options)
  })
  const records = parsePorcelainV1Records(stdout)
  if (records.length === 0) {
    return false
  }
  return await anyRecordIsUserDirt(repoPath, records, options)
}

/** Only positively identified Orca-owned untracked symlinks are clean; uncertainty must preserve the user-work blocker. */
async function anyRecordIsUserDirt(
  worktreePath: string,
  records: readonly PorcelainV1Record[],
  options: HostedReviewExecutionOptions
): Promise<boolean> {
  const links = options.sharedLinks
  if (!links?.paths.length || records.some((record) => record.xy !== '??')) {
    return true
  }
  // Tracked or ignored links are absent from these rows and must not invalidate a clean sibling.
  const untracked = new Set<string>()
  for (const { path } of records) {
    untracked.add(path)
    for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
      untracked.add(path.slice(0, i))
    }
  }
  const candidates = links.paths.filter((path) => {
    const safe = getSafeRelativePath(path)
    if (!safe.safe) {
      return false
    }
    // Only a collapsed directory row (including its trailing slash) can hide a nested link.
    const { rel } = safe
    for (let i = rel.indexOf('/'); i !== -1; i = rel.indexOf('/', i + 1)) {
      if (untracked.has(rel.slice(0, i + 1))) {
        return true
      }
    }
    return untracked.has(rel)
  })
  if (!candidates.length) {
    return true
  }
  const gitOptions = getHostedReviewLocalGitOptions(options)
  const sharedLinks = await findExistingWorktreeSymlinkPaths(worktreePath, candidates, {
    wslDistro: gitOptions.wslDistro,
    removalRepo: { path: links.repoPath }
  }).catch(() => [])
  const directories: string[] = []
  for (const { path } of records) {
    if (isAtOrInsideLink(path, sharedLinks)) {
      continue
    }
    if (!path.endsWith('/') || !sharedLinks.some((link) => link.startsWith(path))) {
      return true
    }
    directories.push(path)
  }
  if (!directories.length) {
    return false
  }
  // Exclude verified junctions before asking Git for the first untracked sibling.
  const files = await listUntrackedDirectoryFiles(
    worktreePath,
    directories,
    1,
    gitOptions,
    sharedLinks
  ).catch(() => null)
  return !files || directories.some((dir) => files.get(dir)?.length !== 0)
}

export async function getHostedReviewUpstreamStatus(
  repoPath: string,
  executionHostId: ExecutionHostId,
  options: HostedReviewExecutionOptions = {}
): Promise<GitUpstreamStatus> {
  requireReachableGitRoute(executionHostId)
  // Review creation only inspects hasUpstream/ahead/behind, never exact twin diffs.
  return getUpstreamStatus(repoPath, undefined, {
    ...getHostedReviewLocalGitOptions(options),
    divergedProbeMode: 'fast'
  })
}
