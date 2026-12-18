import type {
  GitHistoryItemRef,
  GitHistoryOptions,
  GitHistoryResult
} from '../../../../../shared/git/history/git-history-types'
import { GIT_CHECK_IGNORE_RPC_PATH_LIMIT } from '../../../../../shared/git/paths/git-check-ignore-stdio'
import type { GitMutationInFlight } from '../../../../../shared/git/commands/git-mutation-in-flight'
import type {
  GitConflictOperation,
  GitStagingArea,
  GitStatusResult
} from '../../../../../shared/git/status/git-status-types'
import type { WorktreeAtRiskLocalFiles } from '../../../../../shared/worktree/removal/at-risk-local-files'
import { resolveLocalWorktreePath, type RuntimeGitContext } from './runtime-git-client-context'
import { captureRuntimeTargetPairing } from '../../rpc/environment-revisions/runtime-target-pairing'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'

export async function getRuntimeGitStatus(
  context: RuntimeGitContext,
  options?: {
    admissionTier?: 'interactive' | 'status' | 'background'
    includeIgnored?: boolean
    includeLineStats?: boolean
    bypassEffectiveUpstreamNegativeCache?: boolean
    reuseLineStats?: boolean
    branchLineTotalMergeBase?: string
    signal?: AbortSignal
    /** A user act that may start a stopped WSL distro; local status only. */
    wakeWslDistro?: boolean
  }
): Promise<GitStatusResult> {
  const target = context.target
  const includeIgnoredArgs = options?.includeIgnored ? { includeIgnored: true } : {}
  const admissionTierArgs = options?.admissionTier ? { admissionTier: options.admissionTier } : {}
  const includeLineStatsArgs =
    options?.includeLineStats === false ? { includeLineStats: false } : {}
  const upstreamCacheBypassArgs = options?.bypassEffectiveUpstreamNegativeCache
    ? { bypassEffectiveUpstreamNegativeCache: true }
    : {}
  const lineStatsReuseArgs = options?.reuseLineStats ? { reuseLineStats: true } : {}
  const branchLineTotalArgs = options?.branchLineTotalMergeBase
    ? { branchLineTotalMergeBase: options.branchLineTotalMergeBase }
    : {}
  if (target.kind === 'local' || !context.worktreeId) {
    return callLocalGitStatus(
      (requestToken) =>
        window.api.git.status({
          requestToken,
          worktreePath: resolveLocalWorktreePath(context),
          connectionId: context.connectionId,
          ...admissionTierArgs,
          ...includeIgnoredArgs,
          ...includeLineStatsArgs,
          ...upstreamCacheBypassArgs,
          ...lineStatsReuseArgs,
          ...branchLineTotalArgs,
          ...(options?.wakeWslDistro && !context.connectionId ? { wakeWslDistro: true } : {})
        }),
      options?.signal
    )
  }
  return callRuntimeRpc<GitStatusResult>(
    target,
    'git.status',
    {
      worktree: toRuntimeWorktreeSelector(context.worktreeId),
      ...admissionTierArgs,
      ...includeIgnoredArgs,
      ...includeLineStatsArgs,
      ...upstreamCacheBypassArgs,
      ...lineStatsReuseArgs,
      ...branchLineTotalArgs
    },
    {
      timeoutMs: 15_000,
      // Why: idle safety refreshes stay pooled; activity refreshes need cancellation.
      ...(options?.reuseLineStats ? {} : { signal: options?.signal })
    }
  )
}

export async function setRuntimeGitStatusUpstreamRefWatch(
  context: RuntimeGitContext,
  args: { executionHostId: string; branch?: string; upstreamName?: string }
): Promise<void> {
  const target = context.target
  if (target.kind !== 'local' || !context.worktreeId) {
    return
  }
  await window.api.git.setStatusUpstreamRefWatch({
    worktreeId: context.worktreeId,
    worktreePath: resolveLocalWorktreePath(context),
    executionHostId: args.executionHostId,
    ...(context.connectionId ? { connectionId: context.connectionId } : {}),
    ...(args.branch ? { branch: args.branch } : {}),
    ...(args.upstreamName ? { upstreamName: args.upstreamName } : {})
  })
}

let nextGitStatusRequestToken = 0

function assertGitRequestActive(signal: AbortSignal): void {
  if (!signal.aborted) {
    return
  }
  const error = new Error('Git request aborted')
  error.name = 'AbortError'
  throw error
}

async function callLocalGitStatus<T>(
  read: (requestToken?: string) => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (!signal) {
    return read()
  }
  assertGitRequestActive(signal)
  const requestToken = `git-status-${Date.now()}-${++nextGitStatusRequestToken}`
  const cancel = (): void => {
    void window.api.git.cancelStatus({ requestToken }).catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const status = await read(requestToken)
    // Why: best-effort cancellation must not publish a late result as fresh.
    assertGitRequestActive(signal)
    return status
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export async function getRuntimeGitChildCheckoutStatus(
  context: RuntimeGitContext,
  childPath: string,
  signal: AbortSignal
): Promise<Pick<GitStatusResult, 'entries' | 'didHitLimit'>> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    const worktreePath = resolveLocalWorktreePath(context)
    const { connectionId } = context
    return callLocalGitStatus(
      (requestToken) =>
        window.api.git.childCheckoutStatus({ worktreePath, connectionId, childPath, requestToken }),
      signal
    )
  }
  return callRuntimeRpc<Pick<GitStatusResult, 'entries' | 'didHitLimit'>>(
    target,
    'git.childCheckoutStatus',
    { worktree: toRuntimeWorktreeSelector(context.worktreeId), childPath },
    { timeoutMs: 15_000, signal }
  )
}

export async function getRuntimeGitSubmoduleStatus(
  context: RuntimeGitContext,
  submodulePath: string,
  area: GitStagingArea = 'unstaged'
): Promise<GitStatusResult> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    return window.api.git.submoduleStatus({
      worktreePath: resolveLocalWorktreePath(context),
      submodulePath,
      connectionId: context.connectionId,
      area
    })
  }
  return callRuntimeRpc<GitStatusResult>(
    target,
    'git.submoduleStatus',
    { worktree: toRuntimeWorktreeSelector(context.worktreeId), submodulePath, area },
    { timeoutMs: 15_000 }
  )
}

export async function getRuntimeGitIgnoredPaths(
  context: RuntimeGitContext,
  paths: string[],
  signal?: AbortSignal
): Promise<string[]> {
  const target = context.target
  if (paths.length === 0) {
    return []
  }
  if (target.kind === 'local' || !context.worktreeId) {
    return window.api.git.checkIgnored({
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId,
      paths
    })
  }
  const worktree = toRuntimeWorktreeSelector(context.worktreeId)
  const check = (batch: string[], owner = target) =>
    callRuntimeRpc<string[]>(
      owner,
      'git.checkIgnored',
      { worktree, paths: batch },
      { timeoutMs: 15_000, admissionSignal: signal }
    )
  const limit = GIT_CHECK_IGNORE_RPC_PATH_LIMIT
  if (paths.length <= limit) {
    return check(paths)
  }

  const pairing = captureRuntimeTargetPairing(target)
  const ignored: string[] = []
  // Start with the smallest batch so superseded refreshes send fewer paths.
  const firstSize = paths.length % limit || limit
  let start = 0
  for (let end = firstSize; end <= paths.length; end += limit) {
    const batch = await check(paths.slice(start, end), pairing.target)
    ignored.push(...batch)
    start = end
  }
  pairing.assertCurrent()
  return ignored
}

export async function getRuntimeWorktreeAtRiskLocalFiles(
  context: RuntimeGitContext,
  signal?: AbortSignal
): Promise<WorktreeAtRiskLocalFiles> {
  if (context.target.kind === 'local' || !context.worktreeId) {
    const args = {
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId
    }
    return signal ? callLocalAtRiskLocalFiles(args, signal) : window.api.git.atRiskLocalFiles(args)
  }
  return callRuntimeRpc<WorktreeAtRiskLocalFiles>(
    context.target,
    'git.atRiskLocalFiles',
    { worktree: toRuntimeWorktreeSelector(context.worktreeId) },
    { timeoutMs: 15_000, ...(signal ? { signal } : {}) }
  )
}

let nextAtRiskLocalFilesRequestToken = 0

async function callLocalAtRiskLocalFiles(
  args: { worktreePath: string; connectionId?: string },
  signal: AbortSignal
): Promise<WorktreeAtRiskLocalFiles> {
  assertGitRequestActive(signal)
  const requestToken = `git-at-risk-${Date.now()}-${++nextAtRiskLocalFilesRequestToken}`
  // Why: a closed preview must stop main's queued git ls-files and file comparisons, not just drop the result.
  const cancel = (): void => {
    void window.api.git.cancelAtRiskLocalFiles({ requestToken }).catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const files = await window.api.git.atRiskLocalFiles({ ...args, requestToken })
    assertGitRequestActive(signal)
    return files
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export async function getRuntimeGitRefs(
  context: RuntimeGitContext,
  query?: string
): Promise<GitHistoryItemRef[]> {
  if (context.target.kind === 'local' || !context.worktreeId) {
    return window.api.git.refs({
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId,
      query
    })
  }
  return callRuntimeRpc(
    context.target,
    'git.refs',
    { worktree: toRuntimeWorktreeSelector(context.worktreeId), query },
    { timeoutMs: 15_000 }
  )
}

export async function getRuntimeGitHistory(
  context: RuntimeGitContext,
  /** `wakeWslDistro`: Refresh, a user act that may start a stopped WSL distro. Local only. */
  { wakeWslDistro, ...options }: GitHistoryOptions & { wakeWslDistro?: boolean } = {}
): Promise<GitHistoryResult> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    return window.api.git.history({
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId,
      ...options,
      ...(wakeWslDistro && !context.connectionId ? { wakeWslDistro: true } : {})
    })
  }
  return callRuntimeRpc<GitHistoryResult>(
    target,
    'git.history',
    { worktree: toRuntimeWorktreeSelector(context.worktreeId), ...options },
    { timeoutMs: 15_000 }
  )
}

export async function getRuntimeGitConflictOperation(
  context: RuntimeGitContext,
  options?: { background?: boolean }
): Promise<GitConflictOperation> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    return window.api.git.conflictOperation({
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId
    })
  }
  return callRuntimeRpc<GitConflictOperation>(
    target,
    'git.conflictOperation',
    { worktree: toRuntimeWorktreeSelector(context.worktreeId) },
    { timeoutMs: 15_000, background: options?.background }
  )
}

export async function getRuntimeGitMutationInFlight(
  context: RuntimeGitContext
): Promise<GitMutationInFlight> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    return window.api.git.mutationInFlight({
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId
    })
  }
  return callRuntimeRpc<GitMutationInFlight>(
    target,
    'git.mutationInFlight',
    { worktree: toRuntimeWorktreeSelector(context.worktreeId) },
    { timeoutMs: 15_000 }
  )
}
