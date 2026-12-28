import {
  OWNER_MESSAGE_KIND_STATES,
  type OwnerMessage,
  type OwnerMessageKind,
  type OwnerQuestionReplies
} from '#shared/owner-messages/owner-message'
import { OrchestrationError } from '../../orchestration-error'
import { generateId } from '../generated-id'
import { OrchestrationStore } from '../orchestration-store'
import { paneKeyMatchSuffix, REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL } from '../pane-key-match'
import {
  isSameAgent,
  toOwnerMessage,
  type OwnerMessageAuthor,
  type OwnerMessageRow
} from './owner-message-rows'

export type { OwnerMessageAuthor } from './owner-message-rows'

/** Created with the tables on open, so no version step is needed; ensureOwnerQuestionColumns adds the rest.
 *  Reset leaves these rows: they are the owner's. */
export const OWNER_MESSAGE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS owner_messages (
  id               TEXT PRIMARY KEY,
  kind             TEXT NOT NULL CHECK(kind IN ('question', 'note')),
  worktree_id      TEXT,
  pane_key         TEXT,
  orca_session_id  TEXT,
  title            TEXT NOT NULL,
  body             TEXT NOT NULL DEFAULT '',
  created_at       INTEGER NOT NULL,
  closed_at        INTEGER,
  agent            TEXT,
  model            TEXT,
  closed_by        TEXT CHECK(closed_by IN ('agent', 'owner'))
);
CREATE INDEX IF NOT EXISTS idx_owner_messages_open ON owner_messages(created_at)
  WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_owner_messages_pane_suffix
  ON owner_messages(${REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL});
CREATE INDEX IF NOT EXISTS idx_owner_messages_session ON owner_messages(orca_session_id);
CREATE INDEX IF NOT EXISTS idx_owner_messages_archive ON owner_messages(closed_at DESC, id)
  WHERE closed_at IS NOT NULL;
`

/** An agent's words: an update names only what changes, and replies replace them all. */
export type OwnerMessageWords = { title?: string; body?: string; replies?: OwnerQuestionReplies }

const NO_EFFECTS = { effectsApplied: false } as const

function notFound(kind: OwnerMessageKind, id: string): OrchestrationError {
  return new OrchestrationError(
    'owner_message_not_found',
    `No ${kind} ${id} of yours was found; your owner may have dealt with it, or another agent wrote it.`,
    NO_EFFECTS
  )
}

/** Which archived messages to delete: these, one source's closed by a time, or all closed before one. */
export type OwnerMessageArchiveDeletion =
  | { ids: readonly string[] }
  | { worktreeId: string | null; closedAtMost: number }
  | { closedBefore: number }

const ANSWER_UNREAD_SQL = `EXISTS (SELECT 1 FROM messages m WHERE m.id = answer_mail_id AND m.read = 0)`

function deletionFilter(which: OwnerMessageArchiveDeletion): [string, (string | number | null)[]] {
  if ('ids' in which) {
    return ['id IN (SELECT value FROM json_each(?))', [JSON.stringify(which.ids)]]
  }
  if ('closedBefore' in which) {
    return ['closed_at < ?', [which.closedBefore]]
  }
  return ['worktree_id IS ? AND closed_at <= ?', [which.worktreeId, which.closedAtMost]]
}

export class OwnerMessageStore extends OrchestrationStore {
  add(
    author: OwnerMessageAuthor,
    message: {
      kind: OwnerMessageKind
      title: string
      body: string
      replies?: OwnerQuestionReplies
    } & Pick<OwnerMessage, 'agent' | 'model'>
  ): OwnerMessage {
    const id = generateId(message.kind)
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO owner_messages (id, kind, worktree_id, pane_key, orca_session_id, title, body,
           ask_json, created_at, updated_at, asker_incarnation, asker_launch_hash, asker_host, agent, model)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        message.kind,
        author.worktreeId,
        author.paneKey,
        author.orcaSessionId,
        message.title,
        message.body,
        message.replies ? JSON.stringify(message.replies) : null,
        now,
        now,
        author.processIncarnation,
        author.launchTokenHash,
        author.askerHost,
        message.agent,
        message.model
      )
    return this.get(id)!
  }

  get(id: string): OwnerMessage | undefined {
    const row = this.row(id)
    return row ? toOwnerMessage(row) : undefined
  }

  /** The agent that asked, as it proved itself then. */
  askerOf(id: string): Pick<OwnerMessageAuthor, 'processIncarnation' | 'launchTokenHash'> {
    const row = this.row(id)
    return {
      processIncarnation: row?.asker_incarnation ?? null,
      launchTokenHash: row?.asker_launch_hash ?? null
    }
  }

  /** Every message the owner has not dealt with and its agent has not removed, oldest first. */
  listOpen(): OwnerMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM owner_messages WHERE closed_at IS NULL ORDER BY created_at, rowid')
      .all()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * of the table this file creates.
    return (rows as OwnerMessageRow[]).map(toOwnerMessage)
  }

  /** The author's own messages of a kind, not a replaced agent's; `all` adds the ones it no longer sees. */
  listOf(author: OwnerMessageAuthor, kind: OwnerMessageKind, all = false): OwnerMessage[] {
    const spec = OWNER_MESSAGE_KIND_STATES[kind]
    const states: readonly string[] = all ? spec.states : spec.agentStates
    const rows = this.db
      .prepare(
        `SELECT * FROM owner_messages
         WHERE kind = ? AND (${REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL} = ? OR orca_session_id = ?)
         ORDER BY created_at, rowid`
      )
      .all(
        kind,
        author.paneKey === null ? null : paneKeyMatchSuffix(author.paneKey),
        author.orcaSessionId
      )
    // The suffix only narrows; isSameAgent decides.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * of the table this file creates.
    return (rows as OwnerMessageRow[])
      .filter((row) => states.includes(row.state) && isSameAgent(row, author))
      .map(toOwnerMessage)
  }

  /** Deletes archived messages, never an open one, nor an answer its agent has not read yet: that agent
   *  reads it from this row, and its question reopens from it if the agent ends first. Returns how many
   *  went and the ids kept. The archive's reads run on the reader thread. */
  deleteArchived(which: OwnerMessageArchiveDeletion): { deleted: number; kept: string[] } {
    const [filter, args] = deletionFilter(which)
    const where = `closed_at IS NOT NULL AND ${filter}`
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects only id.
    const kept = this.db
      .prepare(`SELECT id FROM owner_messages WHERE ${where} AND ${ANSWER_UNREAD_SQL}`)
      .all(...args) as { id: string }[]
    const deleted = this.db
      .prepare(`DELETE FROM owner_messages WHERE ${where} AND NOT ${ANSWER_UNREAD_SQL}`)
      .run(...args).changes
    return { deleted: Number(deleted), kept: kept.map((row) => row.id) }
  }

  /** New words for the author's own message while its owner has not dealt with it. */
  update(
    kind: OwnerMessageKind,
    id: string,
    author: OwnerMessageAuthor,
    change: OwnerMessageWords
  ): OwnerMessage {
    const row = this.ownRow(kind, id, author)
    if (row.state !== 'open') {
      throw new OrchestrationError(
        'owner_message_not_open',
        `The ${kind} ${id} is already ${row.state}, so it can no longer change; add a new one instead.`,
        NO_EFFECTS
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
        `UPDATE owner_messages SET title = ?, body = ?, ask_json = ?, updated_at = ?,
           revision = revision + ? WHERE id = ?`
      )
      .run(next.title, next.body, next.askJson, Date.now(), reworded ? 1 : 0, id)
    return this.get(id)!
  }

  /** The author's own message, now removed; when it already left the owner's list, when and by whom
   *  stays. Removing it again changes nothing. */
  removeOwn(
    kind: OwnerMessageKind,
    id: string,
    author: OwnerMessageAuthor,
    note: string | undefined
  ): OwnerMessage {
    const row = this.ownRow(kind, id, author)
    if (row.state !== 'removed') {
      const now = Date.now()
      this.db
        .prepare(
          `UPDATE owner_messages SET state = 'removed', close_note = ?, updated_at = ?,
             closed_at = COALESCE(closed_at, ?), closed_by = COALESCE(closed_by, 'agent')
           WHERE id = ?`
        )
        .run(note ?? null, now, now, id)
    }
    return this.get(id)!
  }

  /** The owner is done with a message without answering it: a note is read, a question set aside,
   *  which mails its agent nothing. Returns whether this call closed it. */
  closeByOwner(id: string): boolean {
    const now = Date.now()
    return (
      this.db
        .prepare(
          `UPDATE owner_messages
           SET state = CASE kind WHEN 'note' THEN 'read' ELSE 'removed' END,
               closed_at = ?, closed_by = 'owner', updated_at = ?
           WHERE id = ? AND state = 'open'`
        )
        .run(now, now, id).changes === 1
    )
  }

  private row(id: string): OwnerMessageRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * of the table this file creates.
    return this.db.prepare('SELECT * FROM owner_messages WHERE id = ?').get(id) as
      | OwnerMessageRow
      | undefined
  }

  /** Another agent's message reads as absent, so ids leak nothing. */
  private ownRow(kind: OwnerMessageKind, id: string, author: OwnerMessageAuthor): OwnerMessageRow {
    const row = this.row(id)
    if (!row || row.kind !== kind || !isSameAgent(row, author)) {
      throw notFound(kind, id)
    }
    return row
  }
}
