// What the owner's Orca reads of the owner inbox: the feed, and archiving a question.
import type {
  QuestionEntry,
  OwnerInboxList
} from '../../../../../shared/owner-inbox/owner-inbox-entry'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'
import { questionChanged } from './owner-inbox-question-changed'
import {
  selectEntries,
  toEntry,
  type OwnerInboxFilter,
  type SessionRef
} from './owner-inbox-entry-rows'

function sessionOf(filter: OwnerInboxFilter): SessionRef | undefined {
  return filter.paneKey !== undefined || filter.orcaSessionId !== undefined
    ? { paneKey: filter.paneKey ?? null, orcaSessionId: filter.orcaSessionId ?? null }
    : undefined
}

/**
 * What the owner sees of a session or workspace: what still needs them, the questions waiting for an answer,
 * oldest first.
 */
export function listOwnerInbox(this: OrchestrationDb, filter: OwnerInboxFilter): OwnerInboxList {
  return {
    feed: selectEntries(this, {
      worktreeId: filter.worktreeId,
      session: sessionOf(filter),
      states: ['open']
    }).map(toEntry)
  }
}

/**
 * A question the owner archives without answering is removed by them, so it never mails the agent.
 * Dismissing a removed question changes nothing; an answered question is refused, and so is an
 * open question whose wording changed since the owner read `revision`.
 */
export function dismissOwnerInboxQuestion(
  this: OrchestrationDb,
  id: string,
  revision: number
): { entry: QuestionEntry; changed: boolean } {
  const now = Date.now()
  const dismissed = this.db
    .prepare(
      `UPDATE owner_inbox_entries
       SET state = 'removed', updated_at = ?, closed_at = ?, closed_by = 'owner'
       WHERE id = ? AND kind = 'question' AND state = 'open' AND revision = ?`
    )
    .run(now, now, id, revision)
  const entry = this.getOwnerInboxEntry(id)
  if (!entry || entry.kind !== 'question') {
    throw new OrchestrationError('question_not_found', `No question ${id} was found.`, {
      effectsApplied: false
    })
  }
  if (entry.state === 'open' && dismissed.changes === 0) {
    throw questionChanged(entry)
  }
  if (entry.state === 'answered') {
    throw new OrchestrationError('question_not_open', `The question ${id} is already answered.`, {
      effectsApplied: false
    })
  }
  return { entry, changed: dismissed.changes === 1 }
}

export type OwnerInboxOwnerStoreMethods = {
  listOwnerInbox: typeof listOwnerInbox
  dismissOwnerInboxQuestion: typeof dismissOwnerInboxQuestion
}

export function attachOwnerInboxOwnerStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    listOwnerInbox,
    dismissOwnerInboxQuestion
  })
}
