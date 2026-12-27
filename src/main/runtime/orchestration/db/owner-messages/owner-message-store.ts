import type { OwnerMessage, OwnerMessageKind } from '#shared/owner-messages/owner-message'
import { generateId } from '../generated-id'
import { OrchestrationStore } from '../orchestration-store'
import {
  isEquivalentPaneKey,
  paneKeyMatchSuffix,
  REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL
} from '../pane-key-match'

/** Created with the tables on open, so no version step is needed. Reset leaves these rows: they are the owner's. */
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

/** Who writes: a chat by its session, a terminal agent by its pane. */
export type OwnerMessageAuthor = Pick<OwnerMessage, 'worktreeId' | 'paneKey' | 'orcaSessionId'>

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

export class OwnerMessageStore extends OrchestrationStore {
  add(
    author: OwnerMessageAuthor,
    message: Pick<OwnerMessage, 'kind' | 'title' | 'body' | 'agent' | 'model'>
  ): OwnerMessage {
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

  /** Every message the owner has not cleared and its agent has not removed, oldest first. */
  listOpen(): OwnerMessage[] {
    const rows = this.db
      .prepare(
        `SELECT ${COLUMNS} FROM owner_messages WHERE closed_at IS NULL ORDER BY created_at, rowid`
      )
      .all()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COLUMNS names every column of OwnerMessageRow.
    return (rows as OwnerMessageRow[]).map(toMessage)
  }

  /** The author's own open messages. An agent resumed in the same pane still sees what it wrote before. */
  listOpenOf(author: OwnerMessageAuthor, kind: OwnerMessageKind): OwnerMessage[] {
    const rows = this.db
      .prepare(
        `SELECT ${COLUMNS} FROM owner_messages
         WHERE closed_at IS NULL AND kind = ?
           AND (${REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL} = ? OR orca_session_id = ?)
         ORDER BY created_at, rowid`
      )
      .all(
        kind,
        author.paneKey === null ? null : paneKeyMatchSuffix(author.paneKey),
        author.orcaSessionId
      )
    // The suffix only narrows; isEquivalentPaneKey decides whether it is the same pane.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COLUMNS names every column of OwnerMessageRow.
    return (rows as OwnerMessageRow[])
      .filter(
        (row) =>
          (author.orcaSessionId !== null && row.orca_session_id === author.orcaSessionId) ||
          (author.paneKey !== null &&
            row.pane_key !== null &&
            isEquivalentPaneKey(row.pane_key, author.paneKey))
      )
      .map(toMessage)
  }

  /** Returns whether this call closed it; closing a closed message changes nothing. */
  close(id: string, by: 'agent' | 'owner'): boolean {
    return (
      this.db
        .prepare(
          'UPDATE owner_messages SET closed_at = ?, closed_by = ? WHERE id = ? AND closed_at IS NULL'
        )
        .run(Date.now(), by, id).changes === 1
    )
  }
}
