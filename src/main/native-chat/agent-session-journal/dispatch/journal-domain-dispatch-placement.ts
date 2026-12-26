import type Database from '../../../sqlite/sync-database'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import type { JournalDomainSubmissionTarget } from '../submissions/journal-domain-submission-records'
import { readJournalStoredItem } from '../items/journal-stored-output-rows'

export type JournalDomainDispatchItem = {
  item: AgentJournalRenderItem
  ordinal: number
  hidden: boolean
  ownerFence: number
  executionOwner: number | null
}

export function readJournalDomainDispatchItem(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  itemId: string
): JournalDomainDispatchItem | null {
  const row = db
    .prepare(`SELECT payload_json,item_owner_json,ordinal,hidden,owner_fence,execution_owner
    FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?`)
    .get(target.sessionId, target.epoch, itemId)
  return row
    ? {
        item: readJournalStoredItem(
          db,
          [target.sessionId, target.epoch],
          row.payload_json,
          undefined,
          row.item_owner_json
        ),
        ordinal: Number(row.ordinal),
        hidden: Boolean(row.hidden),
        ownerFence: Number(row.owner_fence),
        executionOwner: row.execution_owner === null ? null : Number(row.execution_owner)
      }
    : null
}

type JournalDomainDispatchPlace = {
  sequence: number
  observedAt: number
  turnScope?: AgentJournalTurnScope
} | null

/** Dispatch moves retain the accepted body's revision and ordinal, unlike ordinary content writes. */
export function placeJournalDomainDispatchItem(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  previous: JournalDomainDispatchItem,
  place: JournalDomainDispatchPlace,
  hidden: boolean
): AgentJournalRenderItem[] {
  if (!place && previous.hidden === hidden) {
    return []
  }
  const { sequenceIndex: _priorPlacement, ...item } = previous.item
  return writeJournalDomainCurrentItem(db, target, {
    item: place ? { ...item, ...place } : previous.item,
    previous,
    ordinal: previous.ordinal,
    hidden,
    ownerFence: previous.ownerFence,
    executionOwner: previous.executionOwner
  })
}

/** A message the agent read together with ones sent before it joins the later turn that answers
 *  them all. It moves into that turn here, so every client and paired host draws the same order. */
export function placeJournalSteerInLaterTurn(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  previous: JournalDomainDispatchItem | null,
  next: AgentJournalSubmission,
  sequence: number,
  observedAt: number
): JournalDomainDispatchPlace {
  const answered = next.answeredInTurn
  if (!previous || next.dispatchState !== 'accepted' || answered?.via !== 'steer') {
    return null
  }
  const scope = previous.item.turnScope
  if (scope?.kind === 'turn' && scope.turnItemId === answered.turnItemId) {
    return null
  }
  // A turn that began before the message (one it was steered into) keeps the message where sent.
  const turn = readJournalDomainDispatchItem(db, target, answered.turnItemId)
  return turn && turn.ordinal > previous.ordinal
    ? { sequence, observedAt, turnScope: { kind: 'turn', turnItemId: answered.turnItemId } }
    : null
}
