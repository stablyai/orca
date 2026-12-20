import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { claudePromptUuidForSubmission } from '../structured/lifecycle/claude-structured-session-id'
import type { ClaudeHistoryHead } from './claude-transcript-journal-rows'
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
  leaf: string
  streamPrompt?: string
}

/** What a Claude catch-up plans from, certified against the journal's physical progress. */
export function readClaudeHistoryView(
  history: StructuredAgentSessionHistoryJournal,
  signal: AbortSignal,
  input: {
    sessionId: string
    newestWindow?: 'display' | ((leafUuid: string) => void)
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
      const head: ClaudeHistoryHead =
        input.leafUuid === '' && !covered && input.fromFirstPrompt
          ? await history.reads.claudeHistoryHead(input.providerSessionId, signal)
          : { turns: 0 }
      const leaf = input.leafUuid || head.newest || ''
      const streamPrompt =
        input.newestWindow && !hasRunningTurn && leaf.startsWith('block:')
          ? await savedStreamPrompt(history, signal, input, leaf)
          : undefined
      return { hasRows, hasRunningTurn, origin, covered, turns: head.turns, leaf, streamPrompt }
    },
    signal
  )
}

/** A gateway may reuse a streamed block's message ID under a later prompt. */
async function savedStreamPrompt(
  history: StructuredAgentSessionHistoryJournal,
  signal: AbortSignal,
  { providerSessionId, sessionId }: { providerSessionId: string; sessionId: string },
  uuid: string
) {
  const key = agentJournalItemKey({ provider: 'claude', sessionId: providerSessionId, uuid })
  const rows = await history.reads.historyItems([key], { signal })
  const item = rows.find((row) => row.key === key)?.item
  if (!item) {
    return undefined
  }
  const scope = item.turnScope
  // Old thread-scoped first replies have no turn row.
  const user =
    scope?.kind === 'turn'
      ? readAgentJournalTurn(rows.find((row) => row.key === scope.turnItemId)?.item?.body)
          ?.userItemId
      : (await history.reads.promptItem('first'))?.itemId
  if (!user) {
    return undefined
  }
  const prompt = parseAgentJournalItemKey(user)
  if (prompt?.provider === 'claude' && prompt.sessionId === providerSessionId) {
    return prompt.uuid
  }
  return prompt?.provider === 'orca' ? claudePromptUuidForSubmission(sessionId, user) : undefined
}
