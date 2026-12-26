import { join } from 'node:path'
import { createOnDemandScanGate } from './worktree-git-common-on-demand-scan-gate'
import { PRIMARY_CHECKOUT_METADATA_FILES } from './worktree-git-common-metadata-files'
import { createGitCommonPollBackoff } from './worktree-git-common-poll-backoff'
import {
  createWorktreeStatOwner,
  readWorktreeStats,
  WORKTREE_STAT_RETRY_MS
} from '../stat-worker/worktree-stat-client'
import type {
  WorktreeBasePollEvent,
  WorktreeBaseSubscription,
  WorktreePollerWindowVisibility
} from '../base-directory/worktree-base-directory-poller'

// Ungated backstops bound missed same-granule index writes on coarse-timestamp filesystems.
const INDEX_BACKSTOP_TICKS = 15
const MIN_SLICE_INTERVAL_MS = 250

export type GitCommonPollingSubscription = WorktreeBaseSubscription & {
  /** Run a gated check now without moving the timed sweep; false when skipped (busy, hidden or scanned recently). */
  poke: () => boolean
}

export type GitCommonPollingOptions = {
  /** Reconciliation directly probes in-place leaves each tick and forces a full sweep every N ticks. */
  reconciliationFullScanEveryTicks?: number
  /** Missing snapshots can outlive the native owner they originally retired. */
  onRootMissing?: (initial: boolean) => void
  /** Pokes skip when any scan started this recently; a reveal forces a sweep when the hide spanned an old tick this far apart. */
  minOnDemandScanIntervalMs?: number
}

// Require misses on separate ticks before distrusting the directory gate for the whole catalog.
const DIR_GATE_MISS_TICKS_TO_DISTRUST = 2

export async function startGitCommonPolling(
  commonDirPath: string,
  onEvents: (events: WorktreeBasePollEvent[]) => void,
  pollIntervalMs: number,
  visibility: WorktreePollerWindowVisibility,
  onFullScan?: () => void,
  includePrimary = true,
  getStatusRefPaths: () => readonly string[] = () => [],
  options: GitCommonPollingOptions = {}
): Promise<GitCommonPollingSubscription> {
  let disposed = false
  let ticking = false
  let tickCount = 0
  let pokeSliceCursor = 0
  let sweepSliceCursor = 0
  const reconciliationFullScanEveryTicks = options.reconciliationFullScanEveryTicks
  const isReconciliation = reconciliationFullScanEveryTicks !== undefined
  // Filesystems can ignore child renames in directory metadata; detected misses force ungated sweeps.
  let entryDirGateTrusted = true
  let dirGateMissTicks = 0
  const onDemand = createOnDemandScanGate(options.minOnDemandScanIntervalMs, visibility)
  let pokeAfterScan = false
  let timerDueAt = 0
  let revision: number | undefined
  let rootIdentity: string | null = null
  const backoff = createGitCommonPollBackoff(pollIntervalMs)
  const stop = new AbortController()
  const { owner, forget } = createWorktreeStatOwner()
  const read = async (
    forceFullScan: boolean,
    reconcile: boolean,
    cursor?: number,
    bootstrap = false
  ) => {
    const result = await readWorktreeStats(
      {
        type: 'git-common',
        owner,
        commonDirPath,
        previous: revision,
        includePrimary,
        forceFullScan,
        statusRefPaths: getStatusRefPaths(),
        reconcile,
        pokeCursor: cursor
      },
      stop.signal,
      bootstrap
    )
    if (result.type !== 'git-common') {
      throw new Error('Unexpected Git common stat reply')
    }
    return result
  }
  const initial = await read(false, isReconciliation, undefined, true).catch(() => undefined)
  if (initial) {
    revision = initial.revision
    rootIdentity = initial.rootIdentity
    backoff.noteInitial(initial.commonDirMissing)
    if (initial.rootStatMissing) {
      options.onRootMissing?.(true)
    }
  }
  let sweepSlices = initial?.sweepSlices ?? 1
  let timer: ReturnType<typeof setTimeout> | null = null
  let parkedWhileHidden = false

  // A poke leaves the timed chain alone; a timed tick that lands mid-poke runs once the poke ends.
  let deferredTimedTick: { forceFullScan: boolean } | null = null
  const tick = async (forceFullScan = false, poked = false, retry = false): Promise<void> => {
    if (!poked) {
      if (timer) {
        clearTimeout(timer)
      }
      timer = null
    }
    if (disposed) {
      return
    }
    if (!visibility.isWindowVisible()) {
      if (!poked) {
        parkedWhileHidden = true
      }
      return
    }
    if (ticking) {
      if (!poked) {
        deferredTimedTick = { forceFullScan: forceFullScan || !!deferredTimedTick?.forceFullScan }
      }
      return
    }
    ticking = true
    onDemand.scanStarted(!poked)
    // Measure start-to-start cadence so scan duration does not add a full interval of lag.
    const startedAt = Date.now()
    const continuingSlice = !poked && (sweepSliceCursor > 0 || retry)
    if (!poked && !continuingSlice) {
      tickCount++
    }
    const shouldForceFullScan =
      continuingSlice ||
      (isReconciliation && !entryDirGateTrusted) ||
      forceFullScan ||
      (!poked && tickCount % (reconciliationFullScanEveryTicks ?? INDEX_BACKSTOP_TICKS) === 0)
    const timed = !poked && (!forceFullScan || retry) && isReconciliation && shouldForceFullScan
    let failed = false
    try {
      const next = await read(
        shouldForceFullScan,
        isReconciliation,
        timed
          ? sweepSliceCursor
          : poked && isReconciliation && !shouldForceFullScan
            ? pokeSliceCursor
            : undefined
      )
      if (disposed) {
        return
      }
      const recoveringBaseline = revision === undefined || next.reset
      const rootChanged = next.reset && rootIdentity !== null && rootIdentity !== next.rootIdentity
      if (next.rootStatMissing && (recoveringBaseline || rootIdentity === null)) {
        options.onRootMissing?.(recoveringBaseline)
      }
      revision = next.revision
      rootIdentity = next.rootIdentity
      backoff.noteSuccess(next.commonDirMissing)
      if (next.dirGateMissed && ++dirGateMissTicks >= DIR_GATE_MISS_TICKS_TO_DISTRUST) {
        entryDirGateTrusted = false
      }
      sweepSlices = next.sweepSlices ?? 1
      const slicedSweep = timed && sweepSlices > 1
      if (slicedSweep) {
        sweepSliceCursor = next.pokeCursor ?? 0
      } else {
        pokeSliceCursor = next.pokeCursor ?? pokeSliceCursor
        if (!poked) {
          sweepSliceCursor = 0
        }
      }
      if (slicedSweep ? sweepSliceCursor === 0 : next.didFullScan) {
        onFullScan?.()
      }
      const events = recoveringBaseline
        ? [
            ...(includePrimary
              ? PRIMARY_CHECKOUT_METADATA_FILES.map((name) => join(commonDirPath, name))
              : []),
            ...getStatusRefPaths()
          ].map((path): WorktreeBasePollEvent => ({ type: 'update', path }))
        : next.events
      if (recoveringBaseline) {
        events.unshift({
          type: rootChanged ? 'delete' : 'update',
          path: join(commonDirPath, 'worktrees')
        })
      }
      if (events.length > 0) {
        onEvents(events)
      }
    } catch {
      failed = true
    } finally {
      ticking = false
    }
    if (pokeAfterScan && !disposed) {
      pokeAfterScan = false
      onDemand.retryWhenOpen(poke)
    }
    if (disposed) {
      return
    }
    const deferred = deferredTimedTick
    deferredTimedTick = null
    if (failed) {
      if (timer) {
        clearTimeout(timer)
      }
      const delay = backoff.nextRetryDelayMs()
      timerDueAt = performance.now() + delay
      const nextTimed = timed && !deferred?.forceFullScan
      const retryForce = !nextTimed && (shouldForceFullScan || !!deferred?.forceFullScan)
      timer = setTimeout(() => void tick(retryForce, false, nextTimed), delay)
      timer.unref?.()
      return
    }
    if (poked) {
      if (!deferred || timer) {
        return
      }
      // A gated timed tick that landed mid-poke is covered by it; forced and full-sweep ticks still run.
      const fullSweepDue =
        deferred.forceFullScan ||
        sweepSliceCursor > 0 ||
        (isReconciliation && !entryDirGateTrusted) ||
        (tickCount + 1) % (reconciliationFullScanEveryTicks ?? INDEX_BACKSTOP_TICKS) === 0
      if (fullSweepDue) {
        void tick(deferred.forceFullScan)
        return
      }
      tickCount++
    } else if (deferred?.forceFullScan) {
      void tick(true)
      return
    }
    const nextFullSweep =
      isReconciliation &&
      (!entryDirGateTrusted ||
        (tickCount + 1) % (reconciliationFullScanEveryTicks ?? INDEX_BACKSTOP_TICKS) === 0)
    const cadenceMs = backoff.cadenceMs(
      sweepSlices > 1 && (sweepSliceCursor > 0 || nextFullSweep)
        ? Math.max(MIN_SLICE_INTERVAL_MS, Math.floor(pollIntervalMs / sweepSlices))
        : pollIntervalMs
    )
    // Clamp wall-clock jumps so NTP cannot postpone refreshes beyond one interval.
    const nextDelay = Math.max(0, Math.min(cadenceMs, cadenceMs - (Date.now() - startedAt)))
    timerDueAt = performance.now() + nextDelay
    timer = setTimeout(() => void tick(), nextDelay)
    timer.unref?.()
  }

  const unsubscribeVisibility = visibility.onWindowBecameVisible(() => {
    const spannedOldTick = onDemand.hideSpannedOldTick()
    onDemand.clearHide()
    if (disposed || (!parkedWhileHidden && !spannedOldTick)) {
      return
    }
    parkedWhileHidden = false
    // Resume must force index reads because hidden writes can leave directory signatures unchanged.
    void tick(true)
  })

  const initialDelay =
    revision === undefined
      ? Math.min(pollIntervalMs, WORKTREE_STAT_RETRY_MS)
      : initial?.sweepSlices && initial.sweepSlices > 1 && reconciliationFullScanEveryTicks === 1
        ? Math.max(MIN_SLICE_INTERVAL_MS, Math.floor(pollIntervalMs / initial.sweepSlices))
        : pollIntervalMs
  timerDueAt = performance.now() + initialDelay
  timer = setTimeout(() => void tick(), initialDelay)
  timer.unref?.()

  function poke(): boolean {
    // A pending reveal sweep supersedes the gated check (focus can arrive before show/restore).
    const revealPending = parkedWhileHidden || onDemand.hideSpannedOldTick()
    if (disposed || revealPending || !visibility.isWindowVisible()) {
      return false
    }
    if (backoff.shouldSkipPoke(timer !== null, timerDueAt)) {
      return false
    }
    onDemand.noteRequest()
    // A running scan (possibly stalled on a hung mount) re-arms the retry only when it ends.
    if (ticking) {
      pokeAfterScan = true
      return false
    }
    if (onDemand.scannedRecently()) {
      onDemand.retryWhenOpen(poke)
      return false
    }
    // A full sweep due within 30 s of the first unserved activity covers it; a check now would only precede it.
    const fullSweepDueSoon =
      timer !== null &&
      sweepSlices <= 1 &&
      onDemand.coversRequest(timerDueAt) &&
      ((isReconciliation && !entryDirGateTrusted) ||
        (tickCount + 1) % (reconciliationFullScanEveryTicks ?? INDEX_BACKSTOP_TICKS) === 0)
    if (fullSweepDueSoon) {
      return false
    }
    void tick(false, true)
    return true
  }

  return {
    poke,
    unsubscribe: async () => {
      disposed = true
      stop.abort()
      forget()
      if (timer) {
        clearTimeout(timer)
      }
      unsubscribeVisibility()
      onDemand.dispose()
    }
  }
}
