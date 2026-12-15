import { recordRendererCrashBreadcrumb } from '@/diagnostics/crash-reporting/crash-breadcrumb-recorder'
import {
  recordTerminalOutputQueueDebugPressure,
  terminalOutputSchedulerDebugEnabled,
  terminalOutputSchedulerDebugState
} from './pane-terminal-output-scheduler-debug'
import {
  clearForegroundHoldSafety,
  clearForegroundRelease,
  isEntryDrainable
} from './pane-terminal-foreground-queue-state'
import {
  ALWAYS_REFRESH_FOREGROUND_SYNCHRONOUSLY,
  BACKGROUND_BACKLOG_WARNING,
  FOREGROUND_BACKLOG_WARNING,
  LARGE_BACKLOG_CHARS,
  MAX_BACKGROUND_QUEUE_CHUNKS,
  cancelQueuedSyncVerification,
  fireQueuedAckCredits,
  getTerminalOutputMaxQueueChars,
  queuedByTerminal,
  type QueueEntry,
  type TerminalOutputBeforeWrite
} from './pane-terminal-output-queue-registry'

export function discardDetachedQueueEntry(entry: QueueEntry): void {
  cancelQueuedSyncVerification(entry)
  fireQueuedAckCredits(entry)
  entry.chunks.length = 0
  entry.chunkIndex = 0
  entry.queuedChars = 0
  entry.queuedSyncOpenChunks = 0
  entry.queuedSyncUncertainChunks = 0
  entry.syncTailState = undefined
  entry.highPriority = false
  clearForegroundRelease(entry)
}

export function queueCapExceeded(entry: QueueEntry): boolean {
  return (
    entry.queuedChars > getTerminalOutputMaxQueueChars() ||
    entry.chunks.length - entry.chunkIndex > MAX_BACKGROUND_QUEUE_CHUNKS
  )
}

export function replaceBacklogWithWarning(
  entry: QueueEntry,
  warning: string = BACKGROUND_BACKLOG_WARNING
): void {
  const shouldNotify = !entry.backgroundBacklogDropped
  if (shouldNotify) {
    // Why: field visibility for cap tuning — drop frequency and size decide whether the cap is too small (issue #2836 / #7017).
    recordRendererCrashBreadcrumb('terminal_output_backlog_dropped', {
      foreground: warning === FOREGROUND_BACKLOG_WARNING,
      droppedChars: entry.queuedChars,
      capChars: getTerminalOutputMaxQueueChars()
    })
  }
  let beforeWrite: TerminalOutputBeforeWrite | undefined
  for (let index = entry.chunks.length - 1; index >= entry.chunkIndex; index--) {
    if (entry.chunks[index]?.beforeWrite) {
      beforeWrite = entry.chunks[index].beforeWrite
      break
    }
  }
  clearForegroundHoldSafety(entry)
  cancelQueuedSyncVerification(entry)
  fireQueuedAckCredits(entry)
  const discarded = entry.chunks
  const startIndex = entry.chunkIndex
  entry.chunks = [
    {
      data: warning,
      retainedChars: warning.length,
      syncOpen: 'none',
      foreground: false,
      forceForegroundRefresh: false,
      followupForegroundRefresh: false,
      shouldRefreshForegroundSynchronously: ALWAYS_REFRESH_FOREGROUND_SYNCHRONOUSLY,
      stripTransientCursorShows: false,
      beforeWrite
    }
  ]
  entry.chunkIndex = 0
  entry.queuedChars = warning.length
  entry.queuedSyncOpenChunks = 0
  entry.queuedSyncUncertainChunks = 0
  entry.syncTailState = undefined
  entry.backgroundBacklogDropped = true
  entry.highPriority = true
  entry.foregroundHold = false
  if (terminalOutputSchedulerDebugEnabled && shouldNotify) {
    terminalOutputSchedulerDebugState.droppedBacklogCount++
  }
  clearForegroundRelease(entry)
  recordTerminalOutputQueueDebugPressure()
  entry.onBacklogReplaced?.(discarded, startIndex, shouldNotify)
}

export function hasQueuedChunks(entry: QueueEntry): boolean {
  return entry.chunkIndex < entry.chunks.length
}

export function hasHighPriorityBacklog(): boolean {
  for (const entry of queuedByTerminal.values()) {
    if (
      isEntryDrainable(entry) &&
      (entry.highPriority || entry.queuedChars > LARGE_BACKLOG_CHARS)
    ) {
      return true
    }
  }
  return false
}
