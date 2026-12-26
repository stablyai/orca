import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalHistoryItems } from '../../../native-chat/agent-session-journal/history/journal-history-items'
import type {
  CodexHistoryObservation,
  CodexHistoryObservedTurn
} from './codex-history-source-facts'

/** Rows only append: a prompt an older version skipped would land after its own reply. */
export function skipsDelegatedPrompt(
  turn: CodexHistoryObservedTurn,
  { item, saved }: CodexHistoryObservation
): boolean {
  return (
    item.type === 'functionCallOutput' &&
    !saved &&
    turn.saved?.body.kind === 'turn' &&
    turn.saved.body.state !== 'running'
  )
}

/** The turn's user message; a delegated turn, which no send opened, names its own record. */
export function codexHistoryTurnOpener(
  turn: CodexHistoryObservedTurn,
  journal: Pick<JournalHistoryItems, 'canonicalItemId'>
): string | undefined {
  const observations = [...turn.items.values()]
  const prompt = observations.find(({ item }) => item.type === 'userMessage')
  if (prompt) {
    return prompt.native ?? journal.canonicalItemId(agentJournalItemKey(prompt.identity))
  }
  const delegated = observations.some(
    (observation) =>
      observation.item.type === 'functionCallOutput' && !skipsDelegatedPrompt(turn, observation)
  )
  return delegated ? turn.key : undefined
}
