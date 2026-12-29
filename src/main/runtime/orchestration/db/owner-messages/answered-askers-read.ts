import type { OrchestrationDbConnection } from '../orchestration-db'

export type AnsweredAsker = {
  id: string
  state: string
  read: number
  mail_id: string
  pane_key: string | null
  orca_session_id: string | null
  asker_incarnation: string | null
  asker_launch_hash: string | null
  asker_process: string | null
  asker_host: string | null
}

const ASKER_COLUMNS = `q.id AS id, q.state AS state, q.answer_read_at IS NOT NULL AS read,
    q.answer_mail_id AS mail_id, q.pane_key AS pane_key, q.orca_session_id AS orca_session_id,
    q.asker_incarnation AS asker_incarnation, q.asker_launch_hash AS asker_launch_hash,
    q.asker_process AS asker_process, q.asker_host AS asker_host`

export function readAnsweredAskers(
  connection: OrchestrationDbConnection,
  where: string,
  ...args: string[]
): AnsweredAsker[] {
  const rows = connection.db
    .prepare(
      `SELECT ${ASKER_COLUMNS} FROM owner_messages q
       WHERE q.kind = 'question' AND q.answer_mail_id IS NOT NULL AND ${where}`
    )
    .all(...args)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ASKER_COLUMNS names every field of AnsweredAsker.
  return rows as AnsweredAsker[]
}

export function readUnreadProcessAskers(connection: OrchestrationDbConnection): AnsweredAsker[] {
  return readAnsweredAskers(connection, 'q.answer_read_at IS NULL AND q.asker_process IS NOT NULL')
}
