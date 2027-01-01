import { selectJournalEligibleQueueCard } from '../input-order/journal-domain-input-eligibility'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import type { JournalAutomaticSelection } from '../journal-automatic-submission'
import type { JournalSqlQueueFacts } from '../store/journal-sql-queued-messages'
import {
  codexRunningTurnOptions,
  structuredMessageSteeringOptionsDiffer
} from '#shared/agent-session/options/codex-message-compiler'
import { queuedCardTurnOptions } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { QueuedMessageRow } from '../queued-messages/queued-message-table'

/** What a card runs on, and whether the running turn can take it: one rule for picking and claiming. */
export function queuedCardSteerSettings(
  selection: Pick<JournalAutomaticSelection, 'steering' | 'cardPicksApply'>,
  card: QueuedMessageRow,
  chat: Parameters<typeof queuedCardTurnOptions>[2] | null
) {
  const options = queuedCardTurnOptions(card, selection.cardPicksApply === true, chat ?? undefined)
  const differ = structuredMessageSteeringOptionsDiffer(selection.steering, options)
  // Decided at the claim, not admission: a held card may open its own turn on its own settings.
  const joinedOptions =
    differ && card.steerWithRunningTurnOptions
      ? codexRunningTurnOptions(selection.steering, options)
      : null
  return { options, joinedOptions, joinsTurn: !differ || joinedOptions !== null }
}

/** Current work and ordered cards are decided at the same fixed edit-hold instant. */
export function selectJournalAutomaticSubmission(
  scope: JournalSqlScope,
  selection: JournalAutomaticSelection,
  now: number,
  facts: JournalSqlQueueFacts
) {
  const child = selection.child
  return selectJournalEligibleQueueCard(
    scope,
    selection.authority,
    now,
    facts,
    true,
    undefined,
    Boolean(
      child?.ready &&
      !child.closing &&
      !child.stopping &&
      selection.authority.child?.fence === child.fence
    ),
    selection.mailJoinsTurn,
    selection.picks,
    selection.takesSendNow === true,
    {
      queueBoundary: selection.queueBoundary,
      steersWait: selection.steersWait,
      // Codex's boundary is inside a goal turn, which is still at work: a Task waits for its end.
      cardJoinsTurn: (card, chat) =>
        (selection.steering.kind === 'other' ||
          card.body.from?.orchestration?.message !== 'task') &&
        queuedCardSteerSettings(selection, card, chat).joinsTurn
    }
  )
}
