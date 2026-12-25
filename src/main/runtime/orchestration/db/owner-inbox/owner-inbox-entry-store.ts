// What the owner is asked from an agent session: one row per question, kept after the agent removes it. Reset leaves these rows: they are the owner's, not orchestration work.
import type { QuestionReplies } from '../../../../../shared/rpc-contract/owner-inbox-params'
import {
  OWNER_INBOX_KIND_SPECS,
  type QuestionEntry,
  type OwnerInboxEntry,
  type OwnerInboxKind
} from '../../../../../shared/owner-inbox/owner-inbox-entry'
import { OrchestrationError } from '../../orchestration-error'
import { generateId } from '../generated-id'
import type { OrchestrationDb } from '../orchestration-db'
import { questionChanged } from './owner-inbox-question-changed'
import {
  withdrawUnreadQuestionAnswers,
  type OwnerInboxAnswerWithdrawalMethods
} from './owner-inbox-answer-withdrawal'
import {
  attachOwnerInboxOwnerStore,
  type OwnerInboxOwnerStoreMethods
} from './owner-inbox-owner-store'
import {
  ownedBy,
  selectEntries,
  toEntry,
  type OwnerInboxAsker,
  type OwnerInboxRow
} from './owner-inbox-entry-rows'

/** An entry's words as its agent writes them. */
export type OwnerInboxWords = { title?: string; body?: string; replies?: QuestionReplies }

export function addOwnerInboxEntry(
  this: OrchestrationDb,
  entry: { kind: OwnerInboxKind; asker: OwnerInboxAsker; title: string; body: string } & Pick<
    OwnerInboxWords,
    'replies'
  >
): OwnerInboxEntry {
  const id = generateId(entry.kind)
  const now = Date.now()
  const { asker } = entry
  this.db
    .prepare(
      `INSERT INTO owner_inbox_entries (
         id, kind, worktree_id, pane_key, orca_session_id, asker_incarnation, asker_launch_hash,
         asker_agent, asker_model, title, body, ask_json, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      entry.kind,
      asker.worktreeId,
      asker.paneKey,
      asker.orcaSessionId,
      asker.processIncarnation,
      asker.launchTokenHash ?? null,
      asker.agent ?? null,
      asker.model ?? null,
      entry.title,
      entry.body,
      entry.replies ? JSON.stringify(entry.replies) : null,
      now,
      now
    )
  return this.getOwnerInboxEntry(id)!
}

export function getOwnerInboxEntry(this: OrchestrationDb, id: string): OwnerInboxEntry | undefined {
  const row = this.db.prepare('SELECT * FROM owner_inbox_entries WHERE id = ?').get(id)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * of a table this file creates returns OwnerInboxRow or nothing.
  return row ? toEntry(row as OwnerInboxRow) : undefined
}

/** The terminal agent that asked a question, as its asker proved itself then; nulls when none was recorded. */
export function getOwnerInboxAskerIdentity(
  this: OrchestrationDb,
  id: string
): { processIncarnation: string | null; launchTokenHash: string | null } {
  const row = this.db
    .prepare('SELECT asker_incarnation, asker_launch_hash FROM owner_inbox_entries WHERE id = ?')
    .get(id)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the two selected columns of a table this file creates.
  const found = row as Pick<OwnerInboxRow, 'asker_incarnation' | 'asker_launch_hash'> | undefined
  return {
    processIncarnation: found?.asker_incarnation ?? null,
    launchTokenHash: found?.asker_launch_hash ?? null
  }
}

/** The asker's own entries of a kind, not a replaced agent's; `all` adds the closed ones its asker no longer sees. */
export function listOwnerInboxEntriesForAsker(
  this: OrchestrationDb,
  kind: OwnerInboxKind,
  asker: OwnerInboxAsker,
  { all = false }: { all?: boolean } = {}
): OwnerInboxEntry[] {
  const spec = OWNER_INBOX_KIND_SPECS[kind]
  const states = all ? spec.states : spec.askerStates
  return selectEntries(this, { kind, states, session: asker })
    .filter((row) => isSameAgent(row, asker))
    .map(toEntry)
}

function entryNotFound(kind: OwnerInboxKind, id: string): OrchestrationError {
  return new OrchestrationError(`${kind}_not_found`, `No ${kind} ${id} of yours was found.`, {
    effectsApplied: false
  })
}

/** A question answers only the agent that asked, so only that agent changes or takes it back: a chat by its
 *  session, a terminal agent by the process and launch it proved. A newer agent in the pane is another. */
function isSameAgent(row: OwnerInboxRow, asker: OwnerInboxAsker): boolean {
  if (asker.orcaSessionId !== null && row.orca_session_id === asker.orcaSessionId) {
    return true
  }
  return (
    row.asker_incarnation === asker.processIncarnation &&
    row.asker_launch_hash === (asker.launchTokenHash ?? null)
  )
}

/** The asker's own entry of a kind. Another session's reads as absent, so ids leak nothing. */
function ownEntryRow(
  db: OrchestrationDb,
  kind: OwnerInboxKind,
  id: string,
  asker: OwnerInboxAsker
): OwnerInboxRow {
  const found = db.db
    .prepare('SELECT * FROM owner_inbox_entries WHERE id = ? AND kind = ?')
    .get(id, kind)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * of a table this file creates returns OwnerInboxRow or nothing.
  const row = found as OwnerInboxRow | undefined
  if (!row || !ownedBy(row, asker) || !isSameAgent(row, asker)) {
    throw entryNotFound(kind, id)
  }
  return row
}

/** The asker's own entry, now removed; when it already left the feed, when and by whom stays. Removing it
 *  again changes nothing. */
export function removeOwnerInboxEntry(
  this: OrchestrationDb,
  kind: OwnerInboxKind,
  id: string,
  asker: OwnerInboxAsker,
  note: string | undefined
): OwnerInboxEntry {
  const row = ownEntryRow(this, kind, id, asker)
  if (row.state !== 'removed') {
    const now = Date.now()
    this.db
      .prepare(
        `UPDATE owner_inbox_entries
         SET state = 'removed', close_note = ?, updated_at = ?,
             closed_at = COALESCE(closed_at, ?), closed_by = COALESCE(closed_by, 'agent')
         WHERE id = ?`
      )
      .run(note ?? null, now, now, id)
  }
  return this.getOwnerInboxEntry(id)!
}

/** New words for the asker's own entry while the owner has not dealt with it; replies replace them all. */
export function updateOwnerInboxEntry(
  this: OrchestrationDb,
  kind: OwnerInboxKind,
  id: string,
  asker: OwnerInboxAsker,
  change: OwnerInboxWords
): OwnerInboxEntry {
  const row = ownEntryRow(this, kind, id, asker)
  if (row.state !== 'open') {
    throw new OrchestrationError(
      `${kind}_not_open`,
      `The ${kind} ${id} is already ${row.state}, so it can no longer change; add a new one instead.`,
      { effectsApplied: false }
    )
  }
  const next = {
    title: change.title ?? row.title,
    body: change.body ?? row.body,
    askJson: change.replies ? JSON.stringify(change.replies) : row.ask_json
  }
  const reworded =
    next.title !== row.title || next.body !== row.body || next.askJson !== row.ask_json
  this.db
    .prepare(
      `UPDATE owner_inbox_entries
       SET title = ?, body = ?, ask_json = ?, updated_at = ?, revision = revision + ?
       WHERE id = ?`
    )
    .run(next.title, next.body, next.askJson, Date.now(), reworded ? 1 : 0, id)
  return this.getOwnerInboxEntry(id)!
}

/** First answer to the wording the owner read wins and closes the question: a waiting question takes it,
 *  the same text for the same revision again is a no-op, any other is refused. */
export function answerOwnerInboxQuestion(
  this: OrchestrationDb,
  id: string,
  text: string,
  revision: number
): { entry: QuestionEntry; first: boolean } {
  const now = Date.now()
  const claimed = this.db
    .prepare(
      `UPDATE owner_inbox_entries
       SET state = 'answered', answer_text = ?, updated_at = ?, closed_at = ?, closed_by = 'owner'
       WHERE id = ? AND kind = 'question' AND state = 'open' AND revision = ?`
    )
    .run(text, now, now, id, revision)
  const entry = this.getOwnerInboxEntry(id)
  if (!entry || entry.kind !== 'question') {
    throw new OrchestrationError('question_not_found', `No question ${id} was found.`, {
      effectsApplied: false
    })
  }
  if (claimed.changes === 1) {
    return { entry, first: true }
  }
  if (entry.state === 'open') {
    throw questionChanged(entry)
  }
  if (entry.state === 'answered' && entry.answerText === text && entry.revision === revision) {
    return { entry, first: false }
  }
  throw new OrchestrationError(
    'answer_conflict',
    `Question ${id} is already ${entry.state}${entry.answerText ? ` with answer: ${entry.answerText}` : ''}.`,
    { questionId: id, state: entry.state, answer: entry.answerText }
  )
}

export type OwnerInboxEntryStoreMethods = OwnerInboxOwnerStoreMethods &
  OwnerInboxAnswerWithdrawalMethods & {
    addOwnerInboxEntry: typeof addOwnerInboxEntry
    getOwnerInboxEntry: typeof getOwnerInboxEntry
    getOwnerInboxAskerIdentity: typeof getOwnerInboxAskerIdentity
    listOwnerInboxEntriesForAsker: typeof listOwnerInboxEntriesForAsker
    removeOwnerInboxEntry: typeof removeOwnerInboxEntry
    updateOwnerInboxEntry: typeof updateOwnerInboxEntry
    answerOwnerInboxQuestion: typeof answerOwnerInboxQuestion
  }

export function attachOwnerInboxEntryStore(ctor: { prototype: object }): void {
  attachOwnerInboxOwnerStore(ctor)
  Object.assign(ctor.prototype, {
    addOwnerInboxEntry,
    getOwnerInboxEntry,
    getOwnerInboxAskerIdentity,
    listOwnerInboxEntriesForAsker,
    removeOwnerInboxEntry,
    updateOwnerInboxEntry,
    answerOwnerInboxQuestion,
    withdrawUnreadQuestionAnswers
  })
}
