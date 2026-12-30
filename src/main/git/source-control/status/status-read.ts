import type {
  GitBranchLineTotal,
  GitStatusEntry,
  GitStatusResult,
  GitUpstreamStatus
} from '../../../../shared/git/status/git-status-types'
import { resolveGitStatusLimit } from '../../../../shared/git/status/git-status-limit'
import { stableInFlightKey } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { beginGitStatusLineStatsCacheWrite } from '../../../../shared/git/status/git-status-line-stats-write-token'
import {
  clearGitStatusLineStatsCacheKey,
  reuseOrRecomputeGitStatusLineStats
} from '../../../../shared/git/status/git-status-line-stats-cache'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import { readGitCommandFailureStderr } from '../../../../shared/git/commands/git-command-failure-text'
import { readStatusPorcelain } from './status-porcelain-stream'
import { readIgnoreCaseForStatus } from './status-untracked-directories'
import { readIndexRowsPastLimit } from './status-index-past-limit'
import { waitForIndexLockRelease } from './status-index-lock-wait'
import { findExistingWorktreeSymlinkPaths } from '../../worktrees/content-paths/worktree-symlink-detection'
import type { GetStatusOptions } from './get-status-options'
import { statusReadLeaseOwner } from '../git-read-cache-invalidation'
import { readRebaseIndexObservation } from '../mutations/rebase-index-observation'
import { detectConflictOperation } from '../mutations/git-conflict-operation'
import { readBranchNamedDetached } from '../resolve-git-dir'
import {
  readOperationRunIdentity,
  readStableRunIdentity
} from '../mutations/operation-run-identity'
import { parseUnmergedEntry } from '../../../../shared/git/status/git-status-conflict-entries'
import { getPublishTargetDisplayName } from '../../../../shared/git/remotes/git-publish-target-status'
import { errorMessage } from '../../../../shared/errors/error-message'
import { doesBranchOwnPushTargetSync } from '../../remotes/worktree-push-target-ownership'
import {
  getShortBranchName,
  readOrProbeEffectiveUpstreamStatus,
  shouldProbeEffectiveUpstreamStatus
} from '../upstream/effective-upstream-status-probe'
import { readGoneUpstreamStatus } from '../upstream/gone-upstream-status'
import { readPushTargetStatusForGitStatus } from '../upstream/upstream'
import { attachLineStats } from './status-line-stats'
import {
  createBranchLineTotalInput,
  getStatusLineStatsCacheKey
} from './status-branch-line-total-input'
import { reconcileDriveCheckoutSuspects } from '../drive-checkout/drive-checkout-suspect-status'
import { markRecursiveSubmoduleRestores } from '../submodules/submodule-restore-recurse'
import { withRepositoryGitCause } from '../../repository-git-cause'

export async function getStatus(
  worktreePath: string,
  options: GetStatusOptions = {}
): Promise<GitStatusResult> {
  // Reads preserve diff caches; mutations invalidate them and settled entries also validate input stamps.
  const cacheKey = getStatusReadKey(worktreePath, options)
  return statusReadLeaseOwner.lease(cacheKey, options.signal, (sharedSignal) =>
    withRepositoryGitCause(
      worktreePath,
      options,
      // The lease callback belongs to the request that starts the underlying read.
      { family: 'status', reason: 'status-read', cache: 'miss', statusOrigin: options.origin },
      () => runGetStatus(worktreePath, { ...options, signal: sharedSignal })
    )
  )
}

// Led by the worktree's line-stats key so an outside change can detach just that checkout's reads.
function getStatusReadKey(worktreePath: string, options: GetStatusOptions): string {
  const limit = resolveGitStatusLimit(options.limit)
  return `${getStatusLineStatsCacheKey(worktreePath, options)}\0${stableInFlightKey([
    options.admissionTier ?? 'status',
    options.includeIgnored === true,
    options.includeLineStats !== false,
    options.includeUpstreamStatus !== false,
    options.reuseLineStats === true,
    // Totals for different fork points or opt-in states cannot share a lease.
    options.branchLineTotalMergeBase ?? '',
    options.bypassEffectiveUpstreamNegativeCache === true,
    options.pushTarget
      ? [
          options.pushTarget.remoteName,
          options.pushTarget.branchName,
          options.pushTarget.remoteUrl ?? null,
          options.pushTarget.remoteCreated ?? null,
          options.pushTarget.localBranchName ?? null
        ]
      : null,
    limit,
    // Filtering options affect which rows survive and must participate in the cache key.
    options.sharedLinkPaths ?? []
  ])}`
}

// Git's stderr is unbounded and travels to remote clients; the first lines say what failed.
const STATUS_READ_ERROR_MAX_LENGTH = 1_000

export function describeStatusReadError(error: unknown): string {
  const stderr = readGitCommandFailureStderr(error)?.trim()
  const text = stderr || errorMessage(error)
  return sliceAtCodeUnitLimit(text, STATUS_READ_ERROR_MAX_LENGTH)
}

async function runGetStatus(
  worktreePath: string,
  options: GetStatusOptions = {}
): Promise<GitStatusResult> {
  const lineStatsCacheKey = getStatusLineStatsCacheKey(worktreePath, options)
  const lineStatsWriteToken =
    options.includeLineStats === false ? null : beginGitStatusLineStatsCacheWrite(lineStatsCacheKey)
  let upstreamProbe: Promise<GitUpstreamStatus | undefined> | undefined
  let statusSucceeded = false
  let readError: string | undefined
  const requestedLimit = resolveGitStatusLimit(options.limit)

  // Inside the shared lease, so callers arriving during the wait join this read.
  await waitForIndexLockRelease(worktreePath, options)
  // Verified before the read so a link's rows (a junction's whole tree on Windows) never use up the cap;
  // directory-only Git ignore rules cannot hide a link.
  const [sharedLinks, conflictOperation] = await Promise.all([
    findExistingWorktreeSymlinkPaths(worktreePath, options.sharedLinkPaths ?? [], {
      wslDistro: options.wslDistro
    }),
    detectConflictOperation(worktreePath, options)
  ])
  // The paused run's identity is read before the porcelain snapshot starts and again after it ends
  // (below); equal readings bracket the snapshot, so its view and identity belong to one run,
  // unless two runs read identically (a best-effort identity; see readOperationRunIdentity).
  // Costs the probe's few stats ahead of the porcelain read instead of beside it.
  const identityBeforeSnapshot = await readOperationRunIdentity(
    worktreePath,
    conflictOperation,
    options
  ).catch(() => null)
  const {
    parser,
    stoppedEarly,
    error: statusError,
    stampedConfig: porcelainStampedConfig
  } = await readStatusPorcelain(worktreePath, options, requestedLimit, sharedLinks)
  // Keep one observed row beyond the cutoff even when the byte budget stopped Git first.
  const limit = stoppedEarly ? Math.min(requestedLimit, parser.statusLength - 1) : requestedLimit
  let didHitLimit = false
  if (statusError === undefined) {
    didHitLimit = stoppedEarly
    statusSucceeded = true
  } else {
    // Cancellation must reject rather than look like an empty status.
    if (options.signal?.aborted) {
      throw statusError
    }
    readError = describeStatusReadError(statusError)
  }

  let entries: GitStatusEntry[] = []
  const { head, upstreamName, upstreamAheadBehind } = parser.branch
  let { branch } = parser.branch
  if (head && !branch && (await readBranchNamedDetached(worktreePath, options))) {
    branch = 'refs/heads/(detached)'
  }
  // Git omits branch.ab once the tracked ref is gone; an unborn branch has none either way.
  const goneUpstreamName = upstreamAheadBehind || head === '(initial)' ? undefined : upstreamName
  // Node filesystem probes need host paths even when Git reports guest spellings.
  const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options) ?? worktreePath

  // Resolve conflicts in Git output order so the cap cannot hide early conflicts behind later ordinary rows.
  for (const record of parser.statusRecords) {
    if (didHitLimit && entries.length >= limit) {
      break
    }
    if (record.type === 'entry') {
      entries.push(record.entry)
    } else {
      const unmergedEntry = await parseUnmergedEntry(hostWorktreePath, record.line)
      if (unmergedEntry) {
        entries.push(unmergedEntry)
      }
    }
  }
  // Untracked rows print after every changed and unmerged row, so a cap reached among them hid none.
  const lastRecord = parser.statusRecords.at(-1)
  if (didHitLimit && !(lastRecord?.type === 'entry' && lastRecord.entry.area === 'untracked')) {
    // The commit box counts staged rows and blocks on conflicts; neither may hide past the cap.
    entries.push(
      ...(await readIndexRowsPastLimit(worktreePath, hostWorktreePath, entries, options, limit))
    )
  }

  if (statusSucceeded && !didHitLimit) {
    entries = await reconcileDriveCheckoutSuspects(worktreePath, entries, options)
  }
  if (statusSucceeded) {
    entries = await markRecursiveSubmoduleRestores(worktreePath, entries, options)
  }

  const probesUpstream = options.includeUpstreamStatus !== false
  let isOwnedPushTarget = false
  let isTargetedPushTarget = false
  if (
    statusSucceeded &&
    options.pushTarget &&
    doesBranchOwnPushTargetSync({
      currentBranch: branch,
      upstreamName,
      pushTarget: options.pushTarget
    })
  ) {
    isOwnedPushTarget = true
    const expectedUpstreamName = getPublishTargetDisplayName(options.pushTarget)
    if (upstreamName !== expectedUpstreamName || upstreamAheadBehind === undefined) {
      isTargetedPushTarget = true
      if (probesUpstream) {
        upstreamProbe = readPushTargetStatusForGitStatus(worktreePath, head, options.pushTarget, {
          wslDistro: options.wslDistro,
          admissionTier: options.admissionTier,
          divergedProbeMode: 'fast',
          bypassCache: options.bypassEffectiveUpstreamNegativeCache === true
        }).catch(() => undefined)
      }
    }
  } else if (
    statusSucceeded &&
    (!didHitLimit || goneUpstreamName !== undefined) &&
    probesUpstream &&
    (upstreamAheadBehind === undefined || shouldProbeEffectiveUpstreamStatus(branch, upstreamName))
  ) {
    const branchName = getShortBranchName(branch)
    if (branchName) {
      // Shared probes outlive individual callers and can run alongside line counts.
      const { signal: _requestSignal, ...sharedProbeOptions } = options
      const probeEffectiveUpstream = () =>
        readOrProbeEffectiveUpstreamStatus(
          worktreePath,
          branchName,
          upstreamName,
          goneUpstreamName !== undefined,
          sharedProbeOptions,
          options.bypassEffectiveUpstreamNegativeCache === true
        )
      upstreamProbe = (
        goneUpstreamName
          ? readGoneUpstreamStatus(
              worktreePath,
              branchName,
              goneUpstreamName,
              porcelainStampedConfig,
              sharedProbeOptions,
              options.bypassEffectiveUpstreamNegativeCache === true
            ).then((status) => status ?? (didHitLimit ? undefined : probeEffectiveUpstream()))
          : probeEffectiveUpstream()
      ).catch(() => undefined)
    }
  }

  // Reuse the stamped config read during porcelain scanning; otherwise read alongside follow-up probes.
  const ignoreCasePromise = readIgnoreCaseForStatus(
    worktreePath,
    options,
    statusSucceeded,
    porcelainStampedConfig
  )

  // Count only populated areas and skip truncated scans to avoid unbounded numstat work.
  let branchLineTotal: GitBranchLineTotal | undefined
  let branchLineTotalUnavailable: string | undefined
  if (!didHitLimit && lineStatsWriteToken !== null) {
    const branchLineTotalInput = createBranchLineTotalInput(
      worktreePath,
      entries,
      options,
      statusSucceeded
    )
    const lineStats = await reuseOrRecomputeGitStatusLineStats({
      cacheKey: lineStatsCacheKey,
      head,
      entries,
      writeToken: lineStatsWriteToken,
      reuse: options.reuseLineStats === true,
      isAborted: () => options.signal?.aborted === true,
      recompute: () => attachLineStats(worktreePath, entries, options),
      ...(branchLineTotalInput ? { branchLineTotal: branchLineTotalInput } : {})
    })
    branchLineTotal = lineStats.branchLineTotal
    branchLineTotalUnavailable = lineStats.branchLineTotalUnavailable
  } else if (lineStatsWriteToken !== null) {
    clearGitStatusLineStatsCacheKey(lineStatsCacheKey, lineStatsWriteToken)
  }

  const [effectiveUpstreamStatus, ignoreCase] = await Promise.all([
    upstreamProbe ?? Promise.resolve(undefined),
    ignoreCasePromise
  ])
  // Cancellation during follow-up probes must still reject.
  if (options.signal?.aborted) {
    const error = new Error('The operation was aborted.')
    error.name = 'AbortError'
    throw error
  }

  // A different reading now means the run changed while the snapshot was taken.
  const operationRunIdentity = await readStableRunIdentity(identityBeforeSnapshot, () =>
    readOperationRunIdentity(worktreePath, conflictOperation, options)
  )
  const indexObservation =
    statusSucceeded && conflictOperation === 'rebase'
      ? await readRebaseIndexObservation(worktreePath, options)
      : null
  const fallbackUpstreamStatus =
    effectiveUpstreamStatus ??
    (upstreamName && upstreamAheadBehind
      ? {
          hasUpstream: true,
          upstreamName,
          ahead: upstreamAheadBehind.ahead,
          behind: upstreamAheadBehind.behind
        }
      : { hasUpstream: false, ahead: 0, behind: 0 })
  const resolvedUpstreamStatus = isTargetedPushTarget
    ? effectiveUpstreamStatus
      ? { ...effectiveUpstreamStatus, hasConfiguredPushTarget: true }
      : undefined
    : isOwnedPushTarget
      ? { ...fallbackUpstreamStatus, hasConfiguredPushTarget: true }
      : fallbackUpstreamStatus
  // Without probes, report only what porcelain alone settles.
  const isUpstreamStatusSettled =
    probesUpstream ||
    (upstreamAheadBehind !== undefined &&
      (isOwnedPushTarget || !shouldProbeEffectiveUpstreamStatus(branch, upstreamName)))
  return {
    entries,
    conflictOperation,
    ...(indexObservation ? { rebaseIndexObservation: indexObservation } : {}),
    // Null, not absent, when unreadable: absence means an older host that never reads it.
    ...(conflictOperation !== 'unknown' ? { operationRunIdentity } : {}),
    head,
    branch,
    ...(ignoreCase ? { ignoreCase: true } : {}),
    ...(readError !== undefined ? { readError } : {}),
    ...(options.includeIgnored ? { ignoredPaths: parser.ignoredPaths } : {}),
    ...(branchLineTotal ? { branchLineTotal } : {}),
    ...(branchLineTotalUnavailable ? { branchLineTotalUnavailable } : {}),
    ...(didHitLimit
      ? { didHitLimit: true, statusLimit: limit, statusLength: parser.statusLength }
      : {}),
    ...(statusSucceeded && isUpstreamStatusSettled && resolvedUpstreamStatus
      ? { upstreamStatus: resolvedUpstreamStatus }
      : {})
  }
}
