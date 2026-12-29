import type {
  OwnerMessage,
  OwnerMessageAuthor,
  OwnerMessageKind,
  OwnerMessageState,
  OwnerQuestionReplies
} from '#shared/owner-messages/owner-message'
import { isEquivalentPaneKey } from '../pane-key-match'

export type OwnerMessageRow = {
  id: string
  kind: OwnerMessageKind
  worktree_id: string | null
  pane_key: string | null
  orca_session_id: string | null
  title: string
  body: string
  created_at: number
  closed_at: number | null
  closed_by: 'agent' | 'owner' | null
  state: OwnerMessageState
  ask_json: string | null
  answer_text: string | null
  close_note: string | null
  updated_at: number
  revision: number
  asker_incarnation: string | null
  asker_launch_hash: string | null
  asker_process: string | null
  asker_host: string | null
  answer_mail_id: string | null
  answer_read_at: number | null
  agent: string | null
  model: string | null
}

export type AskerProcess = { pid: number; start: string; agent: string }

export type OwnerMessageAsker = OwnerMessageAuthor & {
  processIncarnation: string | null
  launchTokenHash: string | null
  process: AskerProcess | null
  askerHost: string | null
}

export function parseAskerProcess(json: string | null): AskerProcess | null {
  if (!json) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(json)
    return parsed &&
      typeof parsed === 'object' &&
      'pid' in parsed &&
      'start' in parsed &&
      'agent' in parsed &&
      typeof parsed.pid === 'number' &&
      typeof parsed.start === 'string' &&
      typeof parsed.agent === 'string'
      ? { pid: parsed.pid, start: parsed.start, agent: parsed.agent }
      : null
  } catch {
    return null
  }
}

function sameProcess(storedJson: string | null, reader: AskerProcess | null): boolean {
  if (storedJson === null) {
    return true
  }
  const stored = parseAskerProcess(storedJson)
  return (
    stored !== null &&
    reader !== null &&
    stored.pid === reader.pid &&
    stored.start === reader.start &&
    stored.agent === reader.agent
  )
}

function parseReplies(json: string | null): OwnerQuestionReplies | null {
  if (!json) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(json)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only add and update write this column, from checked params.
    return parsed && typeof parsed === 'object' ? (parsed as OwnerQuestionReplies) : null
  } catch {
    return null
  }
}

export type OwnerMessageShownRow = Omit<
  OwnerMessageRow,
  | 'asker_incarnation'
  | 'asker_launch_hash'
  | 'asker_process'
  | 'asker_host'
  | 'answer_mail_id'
  | 'answer_read_at'
>

export function toOwnerMessage(row: OwnerMessageShownRow): OwnerMessage {
  return {
    id: row.id,
    kind: row.kind,
    worktreeId: row.worktree_id,
    paneKey: row.pane_key,
    orcaSessionId: row.orca_session_id,
    title: row.title,
    body: row.body,
    createdAt: row.created_at,
    state: row.closed_at === null ? 'open' : row.state,
    revision: row.revision,
    updatedAt: row.updated_at || row.created_at,
    closedAt: row.closed_at,
    closedBy: row.closed_by,
    replies: row.kind === 'question' ? parseReplies(row.ask_json) : null,
    answerText: row.answer_text,
    closeNote: row.close_note,
    agent: row.agent,
    model: row.model
  }
}

export function writtenFrom(
  row: Pick<OwnerMessageRow, 'orca_session_id' | 'pane_key'>,
  author: OwnerMessageAuthor
): boolean {
  return (
    (author.orcaSessionId !== null && row.orca_session_id === author.orcaSessionId) ||
    (author.paneKey !== null &&
      row.pane_key !== null &&
      isEquivalentPaneKey(row.pane_key, author.paneKey))
  )
}

export function isSameAgent(row: OwnerMessageRow, author: OwnerMessageAsker): boolean {
  if (author.orcaSessionId !== null && row.orca_session_id === author.orcaSessionId) {
    return true
  }
  return (
    writtenFrom(row, author) &&
    author.processIncarnation !== null &&
    row.asker_incarnation === author.processIncarnation &&
    (row.asker_launch_hash !== null || row.asker_process !== null) &&
    row.asker_launch_hash === author.launchTokenHash &&
    sameProcess(row.asker_process, author.process)
  )
}
