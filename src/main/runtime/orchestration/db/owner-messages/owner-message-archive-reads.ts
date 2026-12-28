// The archive's reads, run on the orchestration reader thread: a page of previews, one whole body, its sources.
import {
  OWNER_MESSAGE_ARCHIVE_PREVIEW_CHARS,
  type ArchivedOwnerMessage,
  type OwnerMessageArchive,
  type OwnerMessageArchiveCursor,
  type OwnerMessageArchiveSource
} from '#shared/owner-messages/owner-message'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { toOwnerMessage, type OwnerMessageShownRow } from './owner-message-rows'

export type OwnerMessageArchivePageArgs = { limit: number; before?: OwnerMessageArchiveCursor }

// Every column a message shows, the body cut to a preview and whether it was cut.
const PREVIEW_COLUMNS = `id, kind, worktree_id, pane_key, orca_session_id, title,
  substr(body, 1, ${OWNER_MESSAGE_ARCHIVE_PREVIEW_CHARS}) AS body,
  length(body) > ${OWNER_MESSAGE_ARCHIVE_PREVIEW_CHARS} AS body_cut, created_at, closed_at, closed_by,
  state, ask_json, answer_text, close_note, updated_at, revision, agent, model`

type ArchivedRow = OwnerMessageShownRow & { closed_at: number; body_cut: number }

/** Newest closed first, then by id, after `before`; bodies cut to a preview. */
export function readOwnerMessageArchivePage(
  connection: OrchestrationDbConnection,
  { limit, before }: OwnerMessageArchivePageArgs
): OwnerMessageArchive {
  // The bare `closed_at <= ?` lets the archive index seek to the cursor instead of walking up to it.
  const after = before ? 'AND closed_at <= ? AND (closed_at < ? OR id > ?)' : ''
  // One more than the limit shows whether older ones were left out.
  const rows = connection.db
    .prepare(
      `SELECT ${PREVIEW_COLUMNS} FROM owner_messages
       WHERE closed_at IS NOT NULL ${after} ORDER BY closed_at DESC, id LIMIT ?`
    )
    .all(...(before ? [before.closedAt, before.closedAt, before.id] : []), limit + 1)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PREVIEW_COLUMNS names every field of ArchivedRow; closed_at is set by the WHERE.
  const closed = (rows as ArchivedRow[]).map((row): ArchivedOwnerMessage => ({
    ...toOwnerMessage(row),
    closedAt: row.closed_at,
    closedBy: row.closed_by ?? 'owner',
    bodyCut: row.body_cut === 1
  }))
  return { messages: closed.slice(0, limit), truncated: closed.length > limit }
}

/** The whole body of an archived message; null once it is gone. */
export function readOwnerMessageArchiveBody(
  connection: OrchestrationDbConnection,
  { id }: { id: string }
): string | null {
  const row = connection.db
    .prepare('SELECT body FROM owner_messages WHERE id = ? AND closed_at IS NOT NULL')
    .get(id)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects body, a TEXT NOT NULL column.
  return (row as { body: string } | undefined)?.body ?? null
}

/** Every workspace the archive holds messages from, with how many, newest first. */
export function readOwnerMessageArchiveSources(
  connection: OrchestrationDbConnection
): OwnerMessageArchiveSource[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects every field of OwnerMessageArchiveSource.
  return connection.db
    .prepare(
      `SELECT worktree_id AS worktreeId, count(*) AS count, max(closed_at) AS newestClosedAt
       FROM owner_messages WHERE closed_at IS NOT NULL
       GROUP BY worktree_id ORDER BY newestClosedAt DESC`
    )
    .all() as OwnerMessageArchiveSource[]
}
