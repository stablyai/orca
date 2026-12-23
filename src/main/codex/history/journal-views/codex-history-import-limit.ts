import { createHash } from 'node:crypto'
import type { CodexHistoryJournalView } from './codex-history-journal-view'
import type { CodexHistoryHelper } from './codex-history-helper-import'
import { createHistoryCatchUpBatch } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import type { CodexHistoryRead } from '../../structured/threads/codex-structured-thread-history-pages'
import { codexHelperSettlement } from './codex-history-helper-view'
import { terminalHistoryStatus } from './codex-history-source-facts'

const limits = new Set(['too-large', 'history-workspace-too-large', 'history-import-full'])
export function codexHistoryTooLarge(error: unknown): boolean {
  return error instanceof Error && limits.has(error.message)
}

// Only reserve commit time once a page has actually crossed the old single-write limit.
export function readWindow(helper: boolean, input: CodexHistoryRead) {
  const { signal, deadline } = input
  const read = {
    ...input,
    onSplit() {
      const remaining = Math.max(1, deadline - Date.now())
      read.deadline -= Math.min(helper ? 1000 : 5000, Math.ceil(remaining / 3))
      const timeout = AbortSignal.timeout(Math.max(1, read.deadline - Date.now()))
      read.signal = AbortSignal.any([signal, timeout])
    },
    check() {
      input.check()
      if (!helper && (read.signal.aborted || Date.now() >= read.deadline)) {
        throw new Error('history-import-full')
      }
    }
  }
  // Even one helper request may need to record an unavailable marker.
  if (helper) {
    read.onSplit()
  }
  return read
}

// Helpers have no turn markers to resume from. Recheck the newest summary before another full read.
export function helperLimit(
  threadId: string,
  { limited: previous, known }: CodexHistoryJournalView,
  warn: (reason: string, error?: unknown) => void,
  check: () => void,
  pending?: CodexHistoryHelper['pending']
) {
  let version: string | undefined
  let discovered = false
  const record = (marker: string) => {
    const family = marker === version ? pending?.() : undefined
    const queue = family?.children.length ? family : undefined
    const time = marker === 'unavailable' ? Date.now() : 0
    const id = `${codexHelperSettlement(threadId, 'limit')}:${time}:${marker}`
    return createHistoryCatchUpBatch().finish(id, queue ? [queue] : [], queue)
  }
  const unavailable = () => {
    // Retry once immediately and once after a delay. After that, wait for a new lead.
    if (previous === 'unavailable' || previous === 'inactive') {
      return record('inactive')
    }
    return record(previous === 'retry' ? 'unavailable' : 'retry')
  }
  const limit = {
    limited: false,
    onNewest({ id, status, completedAt, completedAtMs }: Record<string, unknown>) {
      if (terminalHistoryStatus(status)) {
        const newest = JSON.stringify([known.size, id, status, completedAt, completedAtMs])
        version = `full-${createHash('sha256').update(newest).digest('hex')}`
      }
    },
    afterDiscovery(empty: boolean) {
      discovered = true
      if (empty) {
        return unavailable()
      }
      // Children need the inherited IDs even when their parent's projection cannot fit.
      if (version && previous === version) {
        limit.limited = true
        return record(version)
      }
      return undefined
    },
    recover(error: unknown) {
      check()
      limit.limited = true
      if (!codexHistoryTooLarge(error)) {
        warn('helper-unavailable', error)
        return unavailable()
      }
      if (!version) {
        throw error
      }
      warn('helper-over-limit', error)
      return record(discovered ? version : 'summary')
    }
  }
  return limit
}
