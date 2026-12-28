// An agent's message for its owner as its row stores it, and who may change it.
import type {
  OwnerMessage,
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
  /** A question's quick replies: `{options, recommended}`. */
  ask_json: string | null
  answer_text: string | null
  close_note: string | null
  updated_at: number
  revision: number
  /** The asker's terminal process when it wrote; an answer goes only to that process. */
  asker_incarnation: string | null
  /** The hash of the launch token that proved that agent; null when it had none. */
  asker_launch_hash: string | null
  /** The execution host the asking terminal agent ran on; null for a chat. */
  asker_host: string | null
  /** The mail that carried the current answer; each answer gets its own. */
  answer_mail_id: string | null
  /** When the agent that asked was shown the current answer; its mail can be taken without that. */
  answer_read_at: number | null
  agent: string | null
  model: string | null
}

/** Who writes: a chat by its session, a terminal agent by its pane, process and launch. */
export type OwnerMessageAuthor = {
  worktreeId: string | null
  paneKey: string | null
  orcaSessionId: string | null
  /** The terminal process behind the pane when it wrote; null for a chat with no terminal. */
  processIncarnation: string | null
  /** The launch token's hash that proved this terminal agent; null for a chat. */
  launchTokenHash: string | null
  /** The execution host of that terminal agent; null for a chat. */
  askerHost: string | null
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

/** The columns a message shows; the asker's proof stays out of what the owner reads. */
export type OwnerMessageShownRow = Omit<
  OwnerMessageRow,
  'asker_incarnation' | 'asker_launch_hash' | 'asker_host' | 'answer_mail_id' | 'answer_read_at'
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
    state: row.state,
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

/** The pane or chat that wrote it. */
export function writtenFrom(row: OwnerMessageRow, author: OwnerMessageAuthor): boolean {
  return (
    (author.orcaSessionId !== null && row.orca_session_id === author.orcaSessionId) ||
    (author.paneKey !== null &&
      row.pane_key !== null &&
      isEquivalentPaneKey(row.pane_key, author.paneKey))
  )
}

/** An answer reaches only the agent that asked, so only that agent changes, lists or takes back what it
 *  wrote: a chat by its session, a terminal agent by the process and launch it proved. A newer agent in
 *  the same pane is another. */
export function isSameAgent(row: OwnerMessageRow, author: OwnerMessageAuthor): boolean {
  if (author.orcaSessionId !== null && row.orca_session_id === author.orcaSessionId) {
    return true
  }
  return (
    writtenFrom(row, author) &&
    author.processIncarnation !== null &&
    row.asker_incarnation === author.processIncarnation &&
    row.asker_launch_hash === author.launchTokenHash
  )
}
