import { isDeepStrictEqual } from 'node:util'
import { CODEX_UNAVAILABLE_IMAGE } from '../../structured/items/codex-image-item-translation'
import { codexMessageBlocks } from '../../structured/items/codex-structured-item-translation'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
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

/** An older version saved nothing for a prompt of only unavailable images, and rows only append:
 *  written now, it would land after the replies or turns that follow it. */
export function skipsUnavailableImagePrompt(
  turn: CodexHistoryObservedTurn,
  observation: CodexHistoryObservation
): boolean {
  const { item, saved, identity } = observation
  if (
    saved ||
    item.type !== 'userMessage' ||
    !codexMessageBlocks(item).every((block) => isDeepStrictEqual(block, CODEX_UNAVAILABLE_IMAGE))
  ) {
    return false
  }
  const items = [...turn.items.values()]
  const turnBody = turn.saved?.body
  return (
    items.slice(items.indexOf(observation) + 1).some((later) => later.saved) ||
    (turnBody?.kind === 'turn' &&
      turnBody.state !== 'running' &&
      turnBody.userItemId === agentJournalItemKey(identity))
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
