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

const PREVIEW = OWNER_MESSAGE_ARCHIVE_PREVIEW_CHARS
const PREVIEW_COLUMNS = `id, kind, worktree_id, pane_key, orca_session_id, title,
  substr(body, 1, ${PREVIEW}) AS body, length(body) > ${PREVIEW} AS body_cut, created_at, closed_at,
  closed_by, state, ask_json,
  CASE WHEN length(answer_text) > ${PREVIEW} THEN substr(answer_text, 1, ${PREVIEW}) || '…'
    ELSE answer_text END AS answer_text,
  close_note, updated_at, revision, agent, model`

type ArchivedRow = OwnerMessageShownRow & { closed_at: number; body_cut: number }

export function readOwnerMessageArchivePage(
  connection: OrchestrationDbConnection,
  { limit, before }: OwnerMessageArchivePageArgs
): OwnerMessageArchive {
  const after = before ? 'AND closed_at <= ? AND (closed_at < ? OR id > ?)' : ''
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
