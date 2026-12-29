import {
  OWNER_MESSAGE_KIND_STATES,
  type OwnerMessage,
  type OwnerMessageAuthor,
  type OwnerMessageKind,
  type OwnerQuestionReplies
} from '#shared/owner-messages/owner-message'
import { OrchestrationError } from '../../orchestration-error'
import { generateId } from '../generated-id'
import { OrchestrationStore } from '../orchestration-store'
import { paneKeyMatchSuffix, REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL } from '../pane-key-match'
import {
  isSameAgent,
  parseAskerProcess,
  toOwnerMessage,
  writtenFrom,
  type OwnerMessageAsker,
  type OwnerMessageRow,
  type OwnerMessageShownRow
} from './owner-message-rows'

export const OWNER_MESSAGE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS owner_messages (
  id                 TEXT PRIMARY KEY,
  kind               TEXT NOT NULL CHECK(kind IN ('question', 'note')),
  worktree_id        TEXT,
  pane_key           TEXT,
  orca_session_id    TEXT,
  title              TEXT NOT NULL,
  body               TEXT NOT NULL DEFAULT '',
  created_at         INTEGER NOT NULL,
  closed_at          INTEGER,
  agent              TEXT,
  model              TEXT,
  closed_by          TEXT CHECK(closed_by IN ('agent', 'owner')),
  state              TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open', 'answered', 'removed', 'read')),
  ask_json           TEXT,
  answer_text        TEXT,
  close_note         TEXT,
  updated_at         INTEGER NOT NULL DEFAULT 0,
  revision           INTEGER NOT NULL DEFAULT 1,
  asker_incarnation  TEXT,
  asker_launch_hash  TEXT,
  asker_process      TEXT,
  asker_host         TEXT,
  answer_mail_id     TEXT,
  answer_read_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_owner_messages_open ON owner_messages(created_at)
  WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_owner_messages_open_pane_suffix
  ON owner_messages(${REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL}) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_owner_messages_open_session ON owner_messages(orca_session_id)
  WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_owner_messages_archive ON owner_messages(closed_at DESC, id)
  WHERE closed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_owner_messages_archive_source
  ON owner_messages(worktree_id, closed_at) WHERE closed_at IS NOT NULL;
`

export const OWNER_MESSAGE_SHOWN_COLUMNS = `id, kind, worktree_id, pane_key, orca_session_id, title,
  body, created_at, closed_at, closed_by, state, ask_json, answer_text, close_note, updated_at,
  revision, agent, model`

export type OwnerMessageWords = { title?: string; body?: string; replies?: OwnerQuestionReplies }

const NO_EFFECTS = { effectsApplied: false } as const

function notFound(kind: OwnerMessageKind, id: string): OrchestrationError {
  return new OrchestrationError(
    'owner_message_not_found',
    `No ${kind} ${id} of yours was found; your owner may have dealt with it, or another agent wrote it.`,
    NO_EFFECTS
  )
}

export type OwnerMessageArchiveDeletion =
  | { messages: readonly { id: string; closedAt: number }[] }
  | { worktreeId: string | null; closedAtMost: number }
  | { closedBefore: number }

export const ANSWER_UNREAD_SQL = `(answer_mail_id IS NOT NULL AND answer_read_at IS NULL)`
const DELETE_BATCH = 500

function deletionFilter(which: OwnerMessageArchiveDeletion): [string, (string | number | null)[]] {
  if ('messages' in which) {
    return [
      `EXISTS (SELECT 1 FROM json_each(?) AS picked
         WHERE json_extract(picked.value, '$.id') = owner_messages.id
           AND json_extract(picked.value, '$.closedAt') = owner_messages.closed_at)`,
      [JSON.stringify(which.messages)]
    ]
  }
  if ('closedBefore' in which) {
    return ['closed_at < ?', [which.closedBefore]]
  }
  return ['worktree_id IS ? AND closed_at <= ?', [which.worktreeId, which.closedAtMost]]
}

const authorArgs = (author: OwnerMessageAuthor): [string | null, string | null] => [
  author.paneKey === null ? null : paneKeyMatchSuffix(author.paneKey),
  author.orcaSessionId
]

export class OwnerMessageStore extends OrchestrationStore {
  private openCountOf(author: OwnerMessageAuthor): number {
    const rows = this.db
      .prepare(
        `SELECT pane_key, orca_session_id FROM owner_messages WHERE closed_at IS NULL
           AND (${REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL} = ? OR orca_session_id = ?)`
      )
      .all(...authorArgs(author))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects exactly these two columns.
    return (rows as Pick<OwnerMessageRow, 'pane_key' | 'orca_session_id'>[]).filter((row) =>
      writtenFrom(row, author)
    ).length
  }

  add(
    author: OwnerMessageAsker,
    message: Pick<OwnerMessage, 'kind' | 'title' | 'body' | 'agent' | 'model'> & {
      replies?: OwnerQuestionReplies
    },
    openLimit: number
  ): OwnerMessage | null {
    if (this.openCountOf(author) >= openLimit) {
      return null
    }
    const id = generateId(message.kind)
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO owner_messages (id, kind, worktree_id, pane_key, orca_session_id, title, body,
           ask_json, created_at, updated_at, asker_incarnation, asker_launch_hash, asker_process,
           asker_host, agent, model)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        author.process ? JSON.stringify(author.process) : null,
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

  askerOf(
    id: string
  ): Pick<OwnerMessageAsker, 'processIncarnation' | 'launchTokenHash' | 'process'> {
    const row = this.row(id)
    return {
      processIncarnation: row?.asker_incarnation ?? null,
      launchTokenHash: row?.asker_launch_hash ?? null,
      process: parseAskerProcess(row?.asker_process ?? null)
    }
  }

  listOpen(maxBytes: number): { messages: OwnerMessage[]; omitted: number } {
    const messages: OwnerMessage[] = []
    let bytes = 0
    let open = 0
    const rows = this.db
      .prepare(
        `SELECT ${OWNER_MESSAGE_SHOWN_COLUMNS},
           (SELECT COUNT(*) FROM owner_messages WHERE closed_at IS NULL) AS open_count
         FROM owner_messages WHERE closed_at IS NULL ORDER BY created_at, rowid`
      )
      .iterate()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: OWNER_MESSAGE_SHOWN_COLUMNS names every column of the shown row.
    for (const row of rows as Iterable<OwnerMessageShownRow & { open_count: number }>) {
      open = Number(row.open_count)
      const message = toOwnerMessage(row)
      bytes += Buffer.byteLength(JSON.stringify(message))
      if (bytes > maxBytes) {
        break
      }
      messages.push(message)
    }
    return { messages, omitted: open - messages.length }
  }

  listOf(author: OwnerMessageAsker, kind: OwnerMessageKind, { all = false } = {}): OwnerMessage[] {
    const closedStates = all
      ? null
      : OWNER_MESSAGE_KIND_STATES[kind].agentStates.filter((state) => state !== 'open')
    const rows = this.db
      .prepare(
        `SELECT * FROM owner_messages
         WHERE kind = ?
           AND (? IS NULL OR closed_at IS NULL OR state IN (SELECT value FROM json_each(?)))
           AND (orca_session_id = ?
             OR (asker_incarnation = ? AND ${REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL} = ?))
         ORDER BY created_at, rowid`
      )
      .all(
        kind,
        closedStates === null ? null : 1,
        JSON.stringify(closedStates ?? []),
        author.orcaSessionId,
        author.processIncarnation,
        author.paneKey === null ? null : paneKeyMatchSuffix(author.paneKey)
      )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * of the table this file creates.
    return (rows as OwnerMessageRow[]).filter((row) => isSameAgent(row, author)).map(toOwnerMessage)
  }

  deleteArchived(which: OwnerMessageArchiveDeletion): { deleted: number; kept: string[] } {
    const [filter, args] = deletionFilter(which)
    const where = `closed_at IS NOT NULL AND ${filter}`
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects only id.
    const kept = this.db
      .prepare(`SELECT id FROM owner_messages WHERE ${where} AND ${ANSWER_UNREAD_SQL}`)
      .all(...args) as { id: string }[]
    const batch = this.db.prepare(
      `DELETE FROM owner_messages WHERE rowid IN (SELECT rowid FROM owner_messages
         WHERE ${where} AND NOT ${ANSWER_UNREAD_SQL} LIMIT ${DELETE_BATCH})`
    )
    let deleted = 0
    for (;;) {
      const changes = Number(batch.run(...args).changes)
      deleted += changes
      if (changes < DELETE_BATCH) {
        break
      }
    }
    return { deleted, kept: kept.map((row) => row.id) }
  }

  update(
    kind: OwnerMessageKind,
    id: string,
    author: OwnerMessageAsker,
    change: OwnerMessageWords
  ): { message: OwnerMessage; changed: boolean } {
    const row = this.ownRow(kind, id, author)
    if (row.closed_at !== null) {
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
    if (next.title === row.title && next.body === row.body && next.askJson === row.ask_json) {
      return { message: toOwnerMessage(row), changed: false }
    }
    this.db
      .prepare(
        `UPDATE owner_messages SET title = ?, body = ?, ask_json = ?, updated_at = ?,
           revision = revision + 1 WHERE id = ?`
      )
      .run(next.title, next.body, next.askJson, Date.now(), id)
    return { message: this.get(id)!, changed: true }
  }

  removeOwn(
    kind: OwnerMessageKind,
    id: string,
    author: OwnerMessageAsker,
    note: string | undefined
  ): { message: OwnerMessage; changed: boolean } {
    const row = this.ownRow(kind, id, author)
    if (row.state === 'removed') {
      return { message: toOwnerMessage(row), changed: false }
    }
    const now = Date.now()
    this.db
      .prepare(
        `UPDATE owner_messages SET state = 'removed', close_note = ?, updated_at = ?,
           closed_at = COALESCE(closed_at, ?), closed_by = COALESCE(closed_by, 'agent')
         WHERE id = ?`
      )
      .run(note ?? null, now, now, id)
    return { message: this.get(id)!, changed: true }
  }

  closeByOwner(messages: readonly { id: string; revision: number }[]): number {
    const now = Date.now()
    return Number(
      this.db
        .prepare(
          `UPDATE owner_messages
           SET state = CASE kind WHEN 'note' THEN 'read' ELSE 'removed' END,
               closed_at = ?, closed_by = 'owner', updated_at = ?
           WHERE closed_at IS NULL AND EXISTS (SELECT 1 FROM json_each(?) AS picked
             WHERE json_extract(picked.value, '$.id') = owner_messages.id
               AND json_extract(picked.value, '$.revision') = owner_messages.revision)`
        )
        .run(now, now, JSON.stringify(messages)).changes
    )
  }

  private row(id: string): OwnerMessageRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * of the table this file creates.
    return this.db.prepare('SELECT * FROM owner_messages WHERE id = ?').get(id) as
      | OwnerMessageRow
      | undefined
  }

  private ownRow(kind: OwnerMessageKind, id: string, author: OwnerMessageAsker): OwnerMessageRow {
    const row = this.row(id)
    if (!row || row.kind !== kind || !isSameAgent(row, author)) {
      throw notFound(kind, id)
    }
    return row
  }
}
