import type {
  OwnerMessage,
  OwnerMessageAuthor,
  OwnerMessageKind
} from '#shared/owner-messages/owner-message'
import { generateId } from '../generated-id'
import { OrchestrationStore } from '../orchestration-store'
import {
  isEquivalentPaneKey,
  paneKeyMatchSuffix,
  REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL
} from '../pane-key-match'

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
CREATE INDEX IF NOT EXISTS idx_owner_messages_open_pane_suffix
  ON owner_messages(${REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL}) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_owner_messages_open_session ON owner_messages(orca_session_id)
  WHERE closed_at IS NULL;
`

type OwnerMessageRow = {
  id: string
  kind: OwnerMessageKind
  worktree_id: string | null
  pane_key: string | null
  orca_session_id: string | null
  title: string
  body: string
  created_at: number
  agent: string | null
  model: string | null
}

const COLUMNS =
  'id, kind, worktree_id, pane_key, orca_session_id, title, body, created_at, agent, model'

const BY_AUTHOR_SQL = `closed_at IS NULL
  AND (${REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL} = ? OR orca_session_id = ?)`

function toMessage(row: OwnerMessageRow): OwnerMessage {
  return {
    id: row.id,
    kind: row.kind,
    worktreeId: row.worktree_id,
    paneKey: row.pane_key,
    orcaSessionId: row.orca_session_id,
    title: row.title,
    body: row.body,
    createdAt: row.created_at,
    agent: row.agent,
    model: row.model
  }
}

const isAuthorOf = (
  author: OwnerMessageAuthor,
  row: Pick<OwnerMessageRow, 'pane_key' | 'orca_session_id'>
): boolean =>
  (author.orcaSessionId !== null && row.orca_session_id === author.orcaSessionId) ||
  (author.paneKey !== null &&
    row.pane_key !== null &&
    isEquivalentPaneKey(row.pane_key, author.paneKey))

const authorArgs = (author: OwnerMessageAuthor): [string | null, string | null] => [
  author.paneKey === null ? null : paneKeyMatchSuffix(author.paneKey),
  author.orcaSessionId
]

export class OwnerMessageStore extends OrchestrationStore {
  private openRowsOf(
    author: OwnerMessageAuthor,
    columns: string,
    kind: OwnerMessageKind | null
  ): OwnerMessageRow[] {
    const rows = this.db
      .prepare(
        `SELECT ${columns} FROM owner_messages WHERE (? IS NULL OR kind = ?) AND ${BY_AUTHOR_SQL}
         ORDER BY created_at, rowid`
      )
      .all(kind, kind, ...authorArgs(author))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every caller selects pane_key and orca_session_id, and reads only the columns it selects.
    return (rows as OwnerMessageRow[]).filter((row) => isAuthorOf(author, row))
  }

  /** Null when the author already has `openLimit` open messages. */
  add(
    author: OwnerMessageAuthor,
    message: Pick<OwnerMessage, 'kind' | 'title' | 'body' | 'agent' | 'model'>,
    openLimit: number
  ): OwnerMessage | null {
    if (this.openRowsOf(author, 'pane_key, orca_session_id', null).length >= openLimit) {
      return null
    }
    const added: OwnerMessage = {
      id: generateId(message.kind),
      kind: message.kind,
      worktreeId: author.worktreeId,
      paneKey: author.paneKey,
      orcaSessionId: author.orcaSessionId,
      title: message.title,
      body: message.body,
      createdAt: Date.now(),
      agent: message.agent,
      model: message.model
    }
    this.db
      .prepare(`INSERT INTO owner_messages (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        added.id,
        added.kind,
        added.worktreeId,
        added.paneKey,
        added.orcaSessionId,
        added.title,
        added.body,
        added.createdAt,
        added.agent,
        added.model
      )
    return added
  }

  /** Oldest first, up to `maxBytes` of their JSON; `omitted` counts the rest. */
  listOpen(maxBytes: number): { messages: OwnerMessage[]; omitted: number } {
    const messages: OwnerMessage[] = []
    let bytes = 0
    let omitted = 0
    const rows = this.db
      .prepare(
        `SELECT ${COLUMNS} FROM owner_messages WHERE closed_at IS NULL ORDER BY created_at, rowid`
      )
      .iterate()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COLUMNS names every column of OwnerMessageRow.
    for (const row of rows as Iterable<OwnerMessageRow>) {
      const message = toMessage(row)
      bytes += Buffer.byteLength(JSON.stringify(message))
      if (omitted > 0 || bytes > maxBytes) {
        omitted += 1
      } else {
        messages.push(message)
      }
    }
    return { messages, omitted }
  }

  listOpenOf(author: OwnerMessageAuthor, kind: OwnerMessageKind): OwnerMessage[] {
    return this.openRowsOf(author, COLUMNS, kind).map(toMessage)
  }

  /** Whether this call closed the author's own open message; another author's reads as absent. */
  closeOwn(author: OwnerMessageAuthor, kind: OwnerMessageKind, id: string): boolean {
    const own = this.openRowsOf(author, 'id, pane_key, orca_session_id', kind).some(
      (row) => row.id === id
    )
    return own && this.closeOpen([id], 'agent') === 1
  }

  /** How many of `ids` this call closed. */
  closeOpen(ids: readonly string[], by: 'agent' | 'owner'): number {
    return Number(
      this.db
        .prepare(
          `UPDATE owner_messages SET closed_at = ?, closed_by = ?
           WHERE closed_at IS NULL AND id IN (SELECT value FROM json_each(?))`
        )
        .run(Date.now(), by, JSON.stringify(ids)).changes
    )
  }
}
