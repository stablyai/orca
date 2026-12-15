// Reading the owner inbox: its row shape and the one query every list of it goes through.
import type { BotItemAsk } from '../../../../../shared/bots/bot-item-ask'
import {
  QuestionRepliesSchema,
  type QuestionReplies
} from '../../../../../shared/rpc-contract/owner-inbox-params'
import type {
  QuestionState,
  OwnerInboxCloser,
  OwnerInboxEntry,
  OwnerInboxKind,
  OwnerInboxState
} from '../../../../../shared/owner-inbox/owner-inbox-entry'
import type { OrchestrationDb } from '../orchestration-db'
import {
  isEquivalentPaneKey,
  paneKeyMatchSuffix,
  REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL
} from '../pane-key-match'

export type OwnerInboxRow = {
  id: string
  kind: OwnerInboxKind
  worktree_id: string | null
  pane_key: string | null
  orca_session_id: string | null
  title: string
  body: string
  /** A question's quick replies: `{options, recommended}`. */
  ask_json: string | null
  state: OwnerInboxState
  answer_text: string | null
  close_note: string | null
  created_at: number
  updated_at: number
  closed_at: number | null
  closed_by: OwnerInboxCloser | null
  revision: number
  /** The asker's terminal process when it asked; an answer goes only to that process. */
  asker_incarnation: string | null
  /** The hash of the launch token that proved that agent; null when its identity had none. */
  asker_launch_hash: string | null
  /** The agent and model the asker named when it asked, as raw ids; for display only. */
  asker_agent: string | null
  asker_model: string | null
}

/** Who wrote an entry: the pane it runs in, or the chat session it is. */
export type OwnerInboxAsker = {
  worktreeId: string | null
  paneKey: string | null
  orcaSessionId: string | null
  /** The terminal process behind the pane at that time; null for a chat with no terminal. */
  processIncarnation: string | null
  /** The launch token's hash that proved this terminal agent; absent for a chat or a hand-typed agent. */
  launchTokenHash?: string | null
  /** The agent and model it ran as, when known; shown on the card, never matched. */
  agent?: string | null
  model?: string | null
}

export type OwnerInboxFilter = {
  paneKey?: string
  orcaSessionId?: string
  worktreeId?: string
}

/** A question's stored quick replies, or null. */
function parseReplies(json: string | null): QuestionReplies | null {
  if (!json) {
    return null
  }
  try {
    const parsed = QuestionRepliesSchema.safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** The quick replies as the one decision they answer, which is the title. */
function askOf(title: string, replies: QuestionReplies | null): BotItemAsk | null {
  return replies ? { questions: [{ prompt: title, ...replies }] } : null
}

export function toEntry(row: OwnerInboxRow): OwnerInboxEntry {
  const shared = {
    id: row.id,
    worktreeId: row.worktree_id,
    paneKey: row.pane_key,
    orcaSessionId: row.orca_session_id,
    title: row.title,
    body: row.body,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at,
    closedBy: row.closed_by,
    revision: row.revision,
    agent: row.asker_agent ?? null,
    model: row.asker_model ?? null
  }
  return {
    ...shared,
    kind: 'question',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the table's CHECK and every write keep a question to its own states.
    state: row.state as QuestionState,
    ask: askOf(row.title, parseReplies(row.ask_json)),
    answerText: row.answer_text,
    closeNote: row.close_note
  }
}

export type SessionRef = Pick<OwnerInboxAsker, 'paneKey' | 'orcaSessionId'>

export function ownedBy(row: OwnerInboxRow, session: SessionRef): boolean {
  return (
    (session.paneKey !== null &&
      row.pane_key !== null &&
      isEquivalentPaneKey(row.pane_key, session.paneKey)) ||
    (session.orcaSessionId !== null && row.orca_session_id === session.orcaSessionId)
  )
}

export function selectEntries(
  db: OrchestrationDb,
  query: {
    kind?: OwnerInboxKind
    states: readonly OwnerInboxState[]
    worktreeId?: string
    // Absent: any session. Present with neither key: no session.
    session?: SessionRef
  }
): OwnerInboxRow[] {
  const where = [`state IN (${query.states.map(() => '?').join(', ')})`]
  const args: (string | number)[] = [...query.states]
  if (query.kind !== undefined) {
    where.push('kind = ?')
    args.push(query.kind)
  }
  if (query.worktreeId !== undefined) {
    where.push('worktree_id = ?')
    args.push(query.worktreeId)
  }
  const { session } = query
  if (session) {
    const candidates: string[] = []
    if (session.paneKey !== null) {
      candidates.push(`${REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL} = ?`)
      args.push(paneKeyMatchSuffix(session.paneKey))
    }
    if (session.orcaSessionId !== null) {
      candidates.push('orca_session_id = ?')
      args.push(session.orcaSessionId)
    }
    if (candidates.length === 0) {
      return []
    }
    where.push(`(${candidates.join(' OR ')})`)
  }
  const rows = db.db
    .prepare(
      `SELECT * FROM owner_inbox_entries WHERE ${where.join(' AND ')} ORDER BY created_at, rowid`
    )
    .all(...args)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * of a table this file creates returns OwnerInboxRow.
  const found = rows as OwnerInboxRow[]
  // The suffix only narrows; a pane key is the same pane when its leaf is.
  return session ? found.filter((row) => ownedBy(row, session)) : found
}
