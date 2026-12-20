import {
  nativeCopyIds,
  usableJournalHistoryOrigin,
  type JournalHistoryOrigin
} from '../../native-chat/agent-session-journal/context-epochs/journal-history-origin'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import { captureHistoryCatchUpView } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import type { StructuredAgentSessionHistoryJournal } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'

export type ClaudeHistoryView = {
  physicalCursor: AgentJournalCursor
  origin: JournalHistoryOrigin | null
  covered?: ReadonlySet<string>
  hasRows: boolean
  hasRunningTurn?: boolean
  /** Root turns the chat holds, bounded to 2 when only first-turn eligibility is needed. */
  turns: number
  newest?: string
}

/** What a Claude catch-up plans from, certified against the journal's physical progress. */
export function readClaudeHistoryView(
  history: StructuredAgentSessionHistoryJournal,
  signal: AbortSignal,
  input: {
    providerSessionId: string
    leafUuid: string
    fromFirstPrompt?: boolean
    skipIfRunningTurn?: boolean
  }
): Promise<ClaudeHistoryView> {
  return captureHistoryCatchUpView(
    history,
    async () => {
      const hasRows = await history.reads.hasItems(signal)
      signal.throwIfAborted()
      const hasRunningTurn = input.skipIfRunningTurn
        ? (await history.reads.runningTurn({ signal })) !== null
        : false
      signal.throwIfAborted()
      const origin = await history.reads.historyOrigin(signal)
      const copy = usableJournalHistoryOrigin(origin)
      const covered =
        copy?.kind === 'native_copy' &&
        copy.unit === 'claude-entry' &&
        copy.agent === 'claude' &&
        copy.providerHandle.kind === 'claude' &&
        copy.providerHandle.sessionId === input.providerSessionId
          ? nativeCopyIds(copy)
          : undefined
      // Only first-turn catch-up without a saved leaf needs to know whether 1 or >1 root turn exists.
      const head =
        input.leafUuid === '' && !covered && input.fromFirstPrompt
          ? await history.reads.claudeHistoryHead(input.providerSessionId, signal)
          : { turns: 0 }
      return { hasRows, hasRunningTurn, origin, covered, ...head }
    },
    signal
  )
}
