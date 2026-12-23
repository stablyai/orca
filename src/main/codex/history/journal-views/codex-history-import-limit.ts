import { createHash } from 'node:crypto'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { createHistoryCatchUpBatch } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import type { CodexHistoryRead } from '../../structured/threads/codex-structured-thread-history-pages'
import { codexHelperSettlement } from './codex-history-helper-view'
import { terminalHistoryStatus } from './codex-history-source-facts'

export function codexHistoryTooLarge(error: unknown): boolean {
  return (
    error instanceof Error &&
    ['too-large', 'history-workspace-too-large', 'history-import-full'].includes(error.message)
  )
}

// Only reserve commit time once a page has actually crossed the old single-write limit.
export function codexHistoryReadWindow(helper: boolean, input: CodexHistoryRead) {
  const { signal, deadline } = input
  const read = {
    ...input,
    onSplit() {
      if (read.signal !== signal) {
        return
      }
      const remaining = Math.max(1, deadline - Date.now())
      read.deadline -= Math.min(helper ? 1000 : 5000, Math.ceil(remaining / 3))
      const timeout = AbortSignal.timeout(Math.max(1, read.deadline - Date.now()))
      read.signal = AbortSignal.any([signal, timeout])
    },
    check() {
      input.check()
      if (
        !helper &&
        read.signal !== signal &&
        (read.signal.aborted || Date.now() >= read.deadline)
      ) {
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
export function codexHelperLimit(
  threadId: string,
  previous: string | undefined,
  expectedCursor: AgentJournalCursor,
  warn: (reason: string, error?: unknown) => void,
  check: () => void
) {
  let version: string | undefined
  let limited = false
  let discovered = false
  const record = (marker: string) => {
    const key = codexHelperSettlement(threadId, 'limit')
    return {
      ...createHistoryCatchUpBatch().finish(
        `${key}:${marker === 'unavailable' ? Date.now() : 0}:${marker}`,
        []
      ),
      expectedCursor
    }
  }
  const unavailable = () => {
    // Retry once immediately and once after a delay. After that, wait for a new lead.
    if (previous === 'unavailable' || previous === 'inactive') {
      return record('inactive')
    }
    return record(previous === 'retry' ? 'unavailable' : 'retry')
  }
  return {
    get limited() {
      return limited
    },
    onNewest(turn: Record<string, unknown>) {
      if (!terminalHistoryStatus(turn.status)) {
        return
      }
      version = createHash('sha256')
        .update(JSON.stringify([1, turn.id, turn.status, turn.completedAt, turn.completedAtMs]))
        .digest('hex')
      if (previous === `summary-${version}`) {
        throw new Error('unchanged-helper-limit')
      }
    },
    afterDiscovery(empty: boolean) {
      discovered = true
      if (empty) {
        return unavailable()
      }
      // Children need the inherited IDs even when their parent's projection cannot fit.
      if (version && previous === version) {
        limited = true
        return record(version)
      }
      return undefined
    },
    recover(error: unknown) {
      check()
      limited = true
      if (error instanceof Error && error.message === 'unchanged-helper-limit') {
        return record(`summary-${version}`)
      }
      if (!codexHistoryTooLarge(error)) {
        warn('helper-unavailable', error)
        return unavailable()
      }
      if (!version) {
        throw error
      }
      warn('helper-over-limit', error)
      return record(discovered ? version : `summary-${version}`)
    }
  }
}
