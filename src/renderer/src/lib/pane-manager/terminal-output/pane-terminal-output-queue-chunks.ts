import { flattenRetainedSlice } from '@/lib/terminal/output/flatten-retained-slice'
import { resolveSynchronizedOutputSafeSplit } from '../../../../../shared/terminal/protocol/escape/terminal-synchronized-output-scan'
import {
  ENQUEUE_SYNC_SCAN_STEP_BUDGET,
  PARSE_GROUND,
  advanceUntilGroundState,
  cloneSyncScanState,
  createSyncScanState,
  scanStringForSyncOpen,
  type SyncScanState
} from '../terminal-rendering/terminal-webgl-sync-escape-scanner'
import type {
  QueueChunkSyncStatus,
  QueueEntry,
  QueuedWrite,
  TerminalOutputBeforeWrite,
  TerminalOutputParsedCallback
} from './pane-terminal-output-queue-registry'
import { recordTerminalOutputQueueDebugPressure } from './pane-terminal-output-scheduler-debug'

function adjustQueuedSyncCounts(
  entry: QueueEntry,
  status: QueueChunkSyncStatus | undefined,
  delta: 1 | -1
): void {
  if (status === 'open') {
    entry.queuedSyncOpenChunks = Math.max(0, (entry.queuedSyncOpenChunks ?? 0) + delta)
  } else if (status === 'uncertain') {
    entry.queuedSyncUncertainChunks = Math.max(0, (entry.queuedSyncUncertainChunks ?? 0) + delta)
  }
}

function classifyChunkSyncOpen(
  entry: QueueEntry,
  data: string
): { syncOpen: QueueChunkSyncStatus; syncEnterState?: SyncScanState } {
  const state = (entry.syncTailState ??= createSyncScanState())
  const enterState = cloneSyncScanState(state)
  const scan = scanStringForSyncOpen(data, state, {
    remainingSteps: ENQUEUE_SYNC_SCAN_STEP_BUDGET
  })
  if (scan === 'open') {
    // Early return stops before chunk end; reset tail conservatively and let drained parser state or split propagation govern boundaries.
    entry.syncTailState = createSyncScanState()
    return { syncOpen: 'open' }
  }
  if (scan === 'budget-exceeded') {
    entry.syncTailState = createSyncScanState()
    return { syncOpen: 'uncertain', syncEnterState: enterState }
  }
  return { syncOpen: 'none' }
}

function propagateResidualEndState(
  entry: QueueEntry,
  residualState: SyncScanState
): 'open-downstream' | 'clean' | 'uncertain' {
  const budget = { remainingSteps: ENQUEUE_SYNC_SCAN_STEP_BUDGET }
  for (
    let i = entry.chunkIndex + 1;
    i < entry.chunks.length && residualState.parseState !== PARSE_GROUND;
    i++
  ) {
    const nextChunk = entry.chunks[i]
    if (nextChunk.syncOpen === 'uncertain') {
      nextChunk.syncEnterState = cloneSyncScanState(residualState)
      return 'clean'
    }
    const boundary = advanceUntilGroundState(nextChunk.data, residualState, budget)
    if (boundary.result === 'open') {
      if (nextChunk.syncOpen !== 'open') {
        adjustQueuedSyncCounts(entry, nextChunk.syncOpen, -1)
        nextChunk.syncOpen = 'open'
        nextChunk.syncEnterState = undefined
        adjustQueuedSyncCounts(entry, 'open', 1)
      }
      return 'open-downstream'
    }
    if (boundary.result === 'budget-exceeded') {
      return 'uncertain'
    }
  }
  if (residualState.parseState !== PARSE_GROUND) {
    entry.syncTailState = cloneSyncScanState(residualState)
  }
  return 'clean'
}

type ForegroundRefreshSyncResolver = () => boolean
const ALWAYS_REFRESH_FOREGROUND_SYNCHRONOUSLY = (): boolean => true

export function takeQueuedChunk(entry: QueueEntry, limit: number): QueuedWrite | null {
  let remaining = limit
  let data = ''
  // Join source chunks once; repeated `data += chunk` can flatten tiny-chunk floods.
  let dataParts: string[] | null = null
  let dataLength = 0
  let foreground: boolean | null = null
  let forceForegroundRefresh = false
  let followupForegroundRefresh = false
  let shouldRefreshForegroundSynchronously: ForegroundRefreshSyncResolver | null = null
  let additionalRefreshSyncResolvers: ForegroundRefreshSyncResolver[] | null = null
  let stripTransientCursorShows = false
  let beforeWrite: TerminalOutputBeforeWrite | undefined
  let additionalBeforeWriteCallbacks: TerminalOutputBeforeWrite[] | null = null
  const parsedCallbacks: TerminalOutputParsedCallback[] = []
  const ackCredits: (() => void)[] = []

  while (remaining > 0 && entry.chunkIndex < entry.chunks.length) {
    const chunk = entry.chunks[entry.chunkIndex]
    if (foreground !== null && chunk.foreground !== foreground) {
      break
    }
    foreground ??= chunk.foreground
    forceForegroundRefresh ||= chunk.forceForegroundRefresh
    followupForegroundRefresh ||= chunk.followupForegroundRefresh
    // Why: one drained write can combine chunks from different renderer states or producers; preserve every forced policy and prep hook.
    if (chunk.forceForegroundRefresh) {
      if (shouldRefreshForegroundSynchronously === null) {
        shouldRefreshForegroundSynchronously = chunk.shouldRefreshForegroundSynchronously
      } else if (
        chunk.shouldRefreshForegroundSynchronously !== shouldRefreshForegroundSynchronously &&
        !additionalRefreshSyncResolvers?.includes(chunk.shouldRefreshForegroundSynchronously)
      ) {
        additionalRefreshSyncResolvers ??= []
        additionalRefreshSyncResolvers.push(chunk.shouldRefreshForegroundSynchronously)
      }
    }
    stripTransientCursorShows ||= chunk.stripTransientCursorShows
    if (!beforeWrite) {
      beforeWrite = chunk.beforeWrite
    } else if (
      chunk.beforeWrite &&
      chunk.beforeWrite !== beforeWrite &&
      !additionalBeforeWriteCallbacks?.includes(chunk.beforeWrite)
    ) {
      additionalBeforeWriteCallbacks ??= []
      additionalBeforeWriteCallbacks.push(chunk.beforeWrite)
    }
    if (chunk.data.length <= remaining) {
      if (dataParts) {
        dataParts.push(chunk.data)
      } else if (dataLength === 0) {
        data = chunk.data
      } else {
        dataParts = [data, chunk.data]
        data = ''
      }
      dataLength += chunk.data.length
      remaining -= chunk.data.length
      entry.queuedChars -= chunk.data.length
      adjustQueuedSyncCounts(entry, chunk.syncOpen, -1)
      // Clear drained slots before the 64-chunk compaction can release them.
      entry.chunks[entry.chunkIndex] = {
        data: '',
        retainedChars: 0,
        syncOpen: 'none',
        foreground: chunk.foreground,
        forceForegroundRefresh: false,
        followupForegroundRefresh: false,
        shouldRefreshForegroundSynchronously: ALWAYS_REFRESH_FOREGROUND_SYNCHRONOUSLY,
        stripTransientCursorShows: false
      }
      entry.chunkIndex += 1
      if (chunk.onParsed) {
        parsedCallbacks.push(chunk.onParsed)
      }
      if (chunk.ackCredit) {
        ackCredits.push(chunk.ackCredit)
      }
      continue
    }

    // Never split inside DEC 2026 or its residual close marker leaves painting frozen until drain/1000ms timeout. remaining > 0 guarantees a positive cut, so the loop cannot stall.
    const splitAt = resolveSynchronizedOutputSafeSplit(chunk.data, remaining)
    const prefix = chunk.data.slice(0, splitAt)
    if (dataParts) {
      dataParts.push(prefix)
    } else if (dataLength === 0) {
      data = prefix
    } else {
      dataParts = [data, prefix]
      data = ''
    }
    dataLength += prefix.length
    const residual = chunk.data.slice(splitAt)
    // Geometric flattening bounds retained parents while keeping total copy work linear.
    const flatten = residual.length * 2 <= chunk.retainedChars
    const residualData = flatten ? flattenRetainedSlice(residual) : residual
    let residualSyncOpen = chunk.syncOpen
    let residualEnterState: SyncScanState | undefined
    if (chunk.syncOpen === 'open' || chunk.syncOpen === 'uncertain') {
      adjustQueuedSyncCounts(entry, chunk.syncOpen, -1)
      const residualState = createSyncScanState()
      const rescan = scanStringForSyncOpen(residualData, residualState, {
        remainingSteps: ENQUEUE_SYNC_SCAN_STEP_BUDGET
      })
      const uncertainBoundary =
        rescan === 'budget-exceeded' ||
        (rescan === 'none' &&
          residualState.parseState !== PARSE_GROUND &&
          propagateResidualEndState(entry, residualState) === 'uncertain')
      residualSyncOpen = rescan === 'open' ? 'open' : uncertainBoundary ? 'uncertain' : 'none'
      residualEnterState = uncertainBoundary ? createSyncScanState() : undefined
      adjustQueuedSyncCounts(entry, residualSyncOpen, 1)
    }
    entry.chunks[entry.chunkIndex] = {
      ...chunk,
      data: residualData,
      retainedChars: flatten ? residual.length : chunk.retainedChars,
      syncOpen: residualSyncOpen,
      syncEnterState: residualEnterState
    }
    entry.queuedChars -= prefix.length
    remaining = 0
  }

  compactConsumedChunks(entry)
  if (entry.queuedChars < 0) {
    entry.queuedChars = 0
  }
  recordTerminalOutputQueueDebugPressure()
  const assembledData = dataParts ? dataParts.join('') : data
  return assembledData
    ? {
        data: assembledData,
        foreground: foreground === true,
        forceForegroundRefresh,
        followupForegroundRefresh,
        shouldRefreshForegroundSynchronously:
          additionalRefreshSyncResolvers && shouldRefreshForegroundSynchronously
            ? () =>
                shouldRefreshForegroundSynchronously() ||
                additionalRefreshSyncResolvers.some((resolve) => resolve())
            : (shouldRefreshForegroundSynchronously ?? ALWAYS_REFRESH_FOREGROUND_SYNCHRONOUSLY),
        stripTransientCursorShows,
        beforeWrite:
          additionalBeforeWriteCallbacks && beforeWrite
            ? (queuedData) => {
                beforeWrite(queuedData)
                for (const callback of additionalBeforeWriteCallbacks) {
                  callback(queuedData)
                }
              }
            : beforeWrite,
        onParsed:
          parsedCallbacks.length > 0
            ? () => {
                for (const callback of parsedCallbacks) {
                  callback()
                }
              }
            : undefined,
        ackCredits
      }
    : null
}

export function compactConsumedChunks(entry: QueueEntry): void {
  if (entry.chunkIndex === 0) {
    return
  }
  if (entry.chunkIndex === entry.chunks.length) {
    entry.chunks.length = 0
    entry.chunkIndex = 0
    entry.queuedSyncOpenChunks = 0
    entry.queuedSyncUncertainChunks = 0
    entry.syncTailState = createSyncScanState()
    return
  }
  if (entry.chunkIndex >= 64) {
    entry.chunks.splice(0, entry.chunkIndex)
    entry.chunkIndex = 0
  }
}

export function enqueueChunk(
  entry: QueueEntry,
  data: string,
  options?: {
    foreground?: boolean
    forceForegroundRefresh?: boolean
    followupForegroundRefresh?: boolean
    shouldRefreshForegroundSynchronously?: ForegroundRefreshSyncResolver
    stripTransientCursorShows?: boolean
    beforeWrite?: TerminalOutputBeforeWrite
    onParsed?: TerminalOutputParsedCallback
    ackCredit?: () => void
  }
): void {
  // Own queued data so producer slices cannot pin larger PTY or restore buffers.
  const owned = flattenRetainedSlice(data)
  const classified = classifyChunkSyncOpen(entry, owned)
  adjustQueuedSyncCounts(entry, classified.syncOpen, 1)
  entry.chunks.push({
    data: owned,
    retainedChars: owned.length,
    syncOpen: classified.syncOpen,
    syncEnterState: classified.syncEnterState,
    foreground: options?.foreground === true,
    forceForegroundRefresh: options?.forceForegroundRefresh === true,
    followupForegroundRefresh: options?.followupForegroundRefresh === true,
    shouldRefreshForegroundSynchronously:
      options?.shouldRefreshForegroundSynchronously ?? ALWAYS_REFRESH_FOREGROUND_SYNCHRONOUSLY,
    stripTransientCursorShows: options?.stripTransientCursorShows === true,
    beforeWrite: options?.beforeWrite,
    onParsed: options?.onParsed,
    ackCredit: options?.ackCredit
  })
  entry.queuedChars += data.length
  recordTerminalOutputQueueDebugPressure()
}
