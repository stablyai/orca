import { writeForegroundTerminalChunk } from './pane-terminal-foreground-render-settle'
import { registerTerminalOutputAckCredits } from './pane-terminal-output-ack-credit'
import {
  armTerminalWriteStallWatch,
  cancelTerminalWriteStallWatch,
  isTerminalWritePipelineCertifiedDead
} from './terminal-write-pipeline-health'
import {
  coalescedQueuedDataNeedsCursorRestore,
  containsDrainableCursorRestore,
  removeTransientCursorShowSequences,
  SYNC_FOREGROUND_FLUSH_CHARS
} from './pane-terminal-cursor-sequencing'
import { enqueueChunk } from './pane-terminal-output-queue-chunks'
import {
  exposeTerminalOutputSchedulerDebugApi,
  terminalOutputSchedulerDebugEnabled,
  terminalOutputSchedulerDebugState
} from './pane-terminal-output-scheduler-debug'
import { flushTerminalOutputImpl } from './pane-terminal-output-flusher'
import { composeParsedCallback, composeWriteFailureCallback } from './pane-terminal-output-pipeline'
import { queueCapExceeded, replaceBacklogWithWarning } from './pane-terminal-output-queue-backlog'
import {
  FOREGROUND_HOLD_SAFETY_DELAY_MS,
  LATENCY_SENSITIVE_FOREGROUND_COALESCE_DELAY_MS,
  LATENCY_SENSITIVE_FOREGROUND_HOLD_SAFETY_DELAY_MS,
  clearForegroundCoalesce,
  clearForegroundHoldSafety,
  clearForegroundRelease,
  createQueueEntry,
  inheritRecentForegroundSafetyFlush,
  scheduleForegroundCoalesceRelease,
  scheduleForegroundHoldSafety
} from './pane-terminal-foreground-queue-state'
import {
  ALWAYS_REFRESH_FOREGROUND_SYNCHRONOUSLY,
  BACKGROUND_FLUSH_DELAY_MS,
  FOREGROUND_BACKLOG_WARNING,
  LARGE_BACKLOG_CHARS,
  discardTerminalOutput,
  queuedByTerminal,
  scheduleDrain,
  type WriteTerminalOutputOptions
} from './pane-terminal-output-queue-registry'
import type { ForegroundTerminalOutputTarget } from './pane-terminal-foreground-render-settle'

export function writeTerminalOutputImpl(
  terminal: ForegroundTerminalOutputTarget,
  data: string,
  options: WriteTerminalOutputOptions
): void {
  exposeTerminalOutputSchedulerDebugApi()
  // Why: recovery may be budget-delayed while PTY output keeps flowing; main owns the authoritative buffer, so credit delivery without waking dead xterm.
  if (isTerminalWritePipelineCertifiedDead(terminal)) {
    options.ackCredit?.()
    return
  }
  if (!data) {
    // Why: an empty write still consumed its delivery — credit or main's in-flight window leaks.
    options.ackCredit?.()
    return
  }

  // Why: a new synchronized frame redraws the screen with its own cursor placement, so a late restore for the previous finished frame is no longer owed; holding it freezes cursor-toggle animations (#78515).
  if (options.foreground && options.supersedesPendingCursorRestore === true) {
    const pending = queuedByTerminal.get(terminal)
    if (pending?.foregroundCoalesce === true && pending.foregroundHold !== true) {
      const prefixChars = options.newSynchronizedFramePrefixChars ?? 0
      const prefix = prefixChars > 0 ? data.slice(0, prefixChars) : ''
      if (pending.queuedChars + prefix.length <= SYNC_FOREGROUND_FLUSH_CHARS) {
        if (prefix) {
          // Why: a restore before the new frame's start marker belongs with the prior frame; flushing without it would expose that frame's transient cursor show.
          enqueueChunk(pending, prefix, {
            foreground: true,
            forceForegroundRefresh: options.forceForegroundRefresh,
            followupForegroundRefresh: options.followupForegroundRefresh,
            shouldRefreshForegroundSynchronously: options.shouldRefreshForegroundSynchronously,
            stripTransientCursorShows: options.stripTransientCursorShows,
            beforeWrite: options.beforeWrite
          })
        }
        clearForegroundRelease(pending)
        flushTerminalOutputImpl(terminal)
        if (prefix) {
          data = data.slice(prefix.length)
        }
      }
      options = { ...options, supersedesPendingCursorRestore: false }
    }
  }

  if (options.foreground) {
    const entry = queuedByTerminal.get(terminal)
    if (entry?.highPriority || options.coalesceForeground || options.holdForeground) {
      const queued = entry ?? createQueueEntry(terminal, options)
      if (entry === undefined && options.coalesceForeground) {
        inheritRecentForegroundSafetyFlush(queued)
      }
      // Sticky: writers that don't track the stream position (notices, idle resets) leave it in place.
      queued.onBacklogReplaced = options.onBacklogReplaced ?? queued.onBacklogReplaced
      queued.highPriority = true
      queuedByTerminal.set(terminal, queued)
      enqueueChunk(queued, data, {
        foreground: true,
        forceForegroundRefresh: options.forceForegroundRefresh,
        followupForegroundRefresh: options.followupForegroundRefresh,
        shouldRefreshForegroundSynchronously: options.shouldRefreshForegroundSynchronously,
        stripTransientCursorShows: options.stripTransientCursorShows,
        beforeWrite: options.beforeWrite,
        onParsed: options.onParsed,
        ackCredit: options.ackCredit
      })
      if (terminalOutputSchedulerDebugEnabled) {
        terminalOutputSchedulerDebugState.foregroundWriteCount++
        terminalOutputSchedulerDebugState.deferredForegroundEnqueueCount++
      }
      // Why: a visible pane's queue was previously uncapped — a flood the drain couldn't keep up with ballooned renderer memory without bound.
      if (queueCapExceeded(queued)) {
        replaceBacklogWithWarning(queued, FOREGROUND_BACKLOG_WARNING)
        scheduleDrain(0)
        return
      }
      if (options.holdForeground) {
        // Why: synchronized-output start/body chunks contain transient cursor moves; holding them prevents Chromium from rasterizing those states.
        if (options.latencySensitive === true) {
          // Why: Codex composer redraws can split the end marker from the input-triggered frame; keep cursor protection without a human-visible fallback delay on typed chars.
          queued.foregroundHoldSafetyDelayMs = Math.min(
            queued.foregroundHoldSafetyDelayMs,
            LATENCY_SENSITIVE_FOREGROUND_HOLD_SAFETY_DELAY_MS
          )
        } else if (!queued.foregroundHold) {
          queued.foregroundHoldSafetyDelayMs = FOREGROUND_HOLD_SAFETY_DELAY_MS
        }
        queued.foregroundHold = true
        clearForegroundCoalesce(queued)
        scheduleForegroundHoldSafety(queued)
        return
      }
      if (options.coalesceForeground || queued.foregroundCoalesce) {
        queued.foregroundHold = false
        clearForegroundHoldSafety(queued)
        const shouldShortenCoalesceForLatencySensitiveForeground = options.latencySensitive === true
        if (shouldShortenCoalesceForLatencySensitiveForeground) {
          // Why: user input echo must not inherit the normal synchronized-frame restore fallback; wait briefly for the restore, then paint.
          queued.foregroundCoalesceDelayMs = Math.min(
            queued.foregroundCoalesceDelayMs,
            LATENCY_SENSITIVE_FOREGROUND_COALESCE_DELAY_MS
          )
        }
        const shouldDrainForLatencySensitiveForeground =
          shouldShortenCoalesceForLatencySensitiveForeground &&
          !coalescedQueuedDataNeedsCursorRestore(queued)
        if (containsDrainableCursorRestore(data) || shouldDrainForLatencySensitiveForeground) {
          clearForegroundRelease(queued)
          scheduleDrain(0)
          return
        }
        // Why: the PTY transport can split TUI synchronized-output end markers from the cursor-restoring bytes; wait for the restore, with the timer as bounded fallback.
        scheduleForegroundCoalesceRelease(queued, {
          rescheduleEarlier: shouldShortenCoalesceForLatencySensitiveForeground
        })
        return
      }
      queued.foregroundHold = false
      clearForegroundRelease(queued)
      scheduleDrain(0)
      return
    }
    if (entry && entry.queuedChars > SYNC_FOREGROUND_FLUSH_CHARS) {
      // Sticky: writers that don't track the stream position (notices, idle resets) leave it in place.
      entry.onBacklogReplaced = options.onBacklogReplaced ?? entry.onBacklogReplaced
      entry.highPriority = true
      enqueueChunk(entry, data, {
        foreground: true,
        forceForegroundRefresh: options.forceForegroundRefresh,
        followupForegroundRefresh: options.followupForegroundRefresh,
        shouldRefreshForegroundSynchronously: options.shouldRefreshForegroundSynchronously,
        stripTransientCursorShows: options.stripTransientCursorShows,
        beforeWrite: options.beforeWrite,
        onParsed: options.onParsed,
        ackCredit: options.ackCredit
      })
      if (terminalOutputSchedulerDebugEnabled) {
        terminalOutputSchedulerDebugState.foregroundWriteCount++
        terminalOutputSchedulerDebugState.deferredForegroundEnqueueCount++
      }
      if (queueCapExceeded(entry)) {
        replaceBacklogWithWarning(entry, FOREGROUND_BACKLOG_WARNING)
      }
      // Why: returning from a hidden window can have megabytes queued — keep byte order but drain async so the first foreground frame isn't pinned behind the whole backlog.
      scheduleDrain(0)
      return
    }
    if (options.latencySensitive === false) {
      let queued = entry
      if (!queued) {
        queued = createQueueEntry(terminal, options)
        queuedByTerminal.set(terminal, queued)
      } else {
        // Sticky: writers that don't track the stream position (notices, idle resets) leave it in place.
        queued.onBacklogReplaced = options.onBacklogReplaced ?? queued.onBacklogReplaced
        queued.highPriority = true
      }
      enqueueChunk(queued, data, {
        foreground: true,
        forceForegroundRefresh: options.forceForegroundRefresh,
        followupForegroundRefresh: options.followupForegroundRefresh,
        shouldRefreshForegroundSynchronously: options.shouldRefreshForegroundSynchronously,
        stripTransientCursorShows: options.stripTransientCursorShows,
        beforeWrite: options.beforeWrite,
        onParsed: options.onParsed,
        ackCredit: options.ackCredit
      })
      if (terminalOutputSchedulerDebugEnabled) {
        terminalOutputSchedulerDebugState.foregroundWriteCount++
        terminalOutputSchedulerDebugState.deferredForegroundEnqueueCount++
      }
      if (queueCapExceeded(queued)) {
        replaceBacklogWithWarning(queued, FOREGROUND_BACKLOG_WARNING)
      }
      // Why: visible command floods are throughput work, not keystroke echo — queue behind a zero-delay drain so one IPC callback can't pin the renderer while input/paint wait.
      scheduleDrain(0)
      return
    }
    flushTerminalOutputImpl(terminal)
    if (terminalOutputSchedulerDebugEnabled) {
      terminalOutputSchedulerDebugState.foregroundWriteCount++
    }
    const ackCreditsParsed = registerTerminalOutputAckCredits(
      terminal,
      options.ackCredit ? [options.ackCredit] : []
    )
    armTerminalWriteStallWatch(terminal, {
      onCertifiedDead: () => discardTerminalOutput(terminal)
    })
    try {
      options.beforeWrite?.(data)
      writeForegroundTerminalChunk(
        terminal,
        options.stripTransientCursorShows ? removeTransientCursorShowSequences(data) : data,
        {
          forceViewportRefresh: options.forceForegroundRefresh === true,
          followupViewportRefresh: options.followupForegroundRefresh === true,
          shouldRefreshViewportSynchronously:
            options.shouldRefreshForegroundSynchronously ?? ALWAYS_REFRESH_FOREGROUND_SYNCHRONOUSLY,
          onParsed: composeParsedCallback(
            terminal,
            options.onParsed,
            ackCreditsParsed,
            undefined,
            data.length > 0
          ),
          onWriteFailure: composeWriteFailureCallback(terminal, ackCreditsParsed)
        }
      )
    } catch (error) {
      // Why: beforeWrite can throw before xterm owns the callback, so consume the delivery here (xterm write throws are caught by the foreground writer).
      ackCreditsParsed?.()
      cancelTerminalWriteStallWatch(terminal)
      throw error
    }
    return
  }

  let entry = queuedByTerminal.get(terminal)
  if (!entry) {
    entry = createQueueEntry(terminal, options)
    entry.highPriority = false
    queuedByTerminal.set(terminal, entry)
  } else {
    // Sticky: writers that don't track the stream position (notices, idle resets) leave it in place.
    entry.onBacklogReplaced = options.onBacklogReplaced ?? entry.onBacklogReplaced
  }
  enqueueChunk(entry, data, {
    beforeWrite: options.beforeWrite,
    onParsed: options.onParsed,
    ackCredit: options.ackCredit
  })
  if (queueCapExceeded(entry)) {
    replaceBacklogWithWarning(entry)
  }
  if (terminalOutputSchedulerDebugEnabled) {
    terminalOutputSchedulerDebugState.backgroundEnqueueCount++
  }
  // Why: letting every non-focused pane call xterm.write immediately spawns a WriteBuffer timer per pane, starving the focused terminal on the shared renderer thread.
  scheduleDrain(
    entry.highPriority || entry.queuedChars > LARGE_BACKLOG_CHARS ? 0 : BACKGROUND_FLUSH_DELAY_MS
  )
}
