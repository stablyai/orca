import { parseAgentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import type { StructuredAgentSessionHistoryJournal } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'

// Both read only linkage, keys and position, so they visit previews.

/** Root turns the chat holds, counting no further than 2. */
export async function claudeRootTurnsUpToTwo(
  reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'visitItems'>,
  signal: AbortSignal
): Promise<number> {
  let turns = 0
  const stop = new AbortController()
  try {
    await reads.visitItems(
      { kinds: ['turn'], outputs: 'preview', signal: AbortSignal.any([signal, stop.signal]) },
      (_key, _sequence, _body, linkage) => {
        if (isRootAgentJournalItem(linkage) && ++turns > 1) {
          stop.abort()
        }
      }
    )
  } catch (error) {
    if (!stop.signal.aborted || signal.aborted) {
      throw error
    }
  }
  return turns
}

/** The newest saved root row Claude's transcript names, as the chat holds it: its uuid. */
export async function newestClaudeRow(
  reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'visitItems'>,
  providerSessionId: string,
  signal?: AbortSignal
): Promise<string | undefined> {
  let newest: { uuid: string; sequence: number; index: number } | undefined
  await reads.visitItems(
    { kinds: ['message'], outputs: 'preview', ...(signal ? { signal } : {}) },
    (key, sequence, _body, linkage, item) => {
      const identity = parseAgentJournalItemKey(key)
      if (
        !isRootAgentJournalItem(linkage) ||
        identity?.provider !== 'claude' ||
        identity.sessionId !== providerSessionId
      ) {
        return
      }
      const index = item.sequenceIndex ?? 0
      if (
        !newest ||
        sequence > newest.sequence ||
        (sequence === newest.sequence && index > newest.index)
      ) {
        newest = { uuid: identity.uuid, sequence, index }
      }
    }
  )
  return newest?.uuid
}
