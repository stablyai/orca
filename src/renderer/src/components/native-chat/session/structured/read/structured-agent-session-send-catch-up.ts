import type { AgentJournalCursor } from '../../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { StructuredAgentSessionState } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'

const SEND_CATCH_UP_GRACE_MS = 5_000

/** The write can succeed while the transcript stream stays silently open. Never replay the write. */
export function createSendCatchUp(read: () => StructuredAgentSessionState, resync: () => void) {
  const receipts = new Map<string, { cursor: AgentJournalCursor; accepted: boolean; due: number }>()
  let timer: ReturnType<typeof setTimeout> | undefined

  function behind(id: string, cursor: AgentJournalCursor, accepted: boolean): boolean {
    const state = read()
    if (!state.cursor) {
      return true
    }
    if (state.cursor.epoch !== cursor.epoch) {
      return false
    }
    return (
      state.cursor.sequence < cursor.sequence ||
      (accepted &&
        state.submissions.some(
          (row) => row.clientMessageId === id && row.dispatchState === 'pending'
        ))
    )
  }

  function check(): void {
    timer = undefined
    for (const [id, { cursor, accepted, due }] of receipts) {
      const remaining = due - performance.now()
      if (remaining > 0) {
        timer = setTimeout(check, Math.ceil(remaining))
        return
      }
      receipts.delete(id)
      if (behind(id, cursor, accepted)) {
        console.debug('[native-chat] resync after send', {
          ack: cursor,
          subscription: read().cursor
        })
        receipts.clear()
        resync()
        return
      }
    }
  }

  return {
    acknowledge(id: string, cursor: AgentJournalCursor, accepted: boolean) {
      console.debug('[native-chat] remote send recorded', {
        ack: cursor,
        subscription: read().cursor
      })
      if (behind(id, cursor, accepted)) {
        receipts.set(id, { cursor, accepted, due: performance.now() + SEND_CATCH_UP_GRACE_MS })
        timer ??= setTimeout(check, SEND_CATCH_UP_GRACE_MS)
      }
    },
    clear() {
      clearTimeout(timer)
      timer = undefined
      receipts.clear()
    }
  }
}
