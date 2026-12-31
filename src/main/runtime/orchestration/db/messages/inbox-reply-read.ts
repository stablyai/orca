import type { OrchestrationDbConnection } from '../orchestration-db'
import type { MessageRow } from '../orchestration-records'
import {
  PENDING_QUESTION_IDS_SQL,
  questionStateReader,
  type QuestionState
} from '../questions/question-states-read'
import { MESSAGE_COLUMN_LIST } from '../row-column-lists'
import { exposeMessageTimestamps } from '../utc-timestamp'
import type { InboxWorktree } from './inbox-worktree-handles'

// One page is copied onto the runtime's thread at once and must fit the reader's capped heap.
const PAGE_MAX_ROWS = 500
const PAGE_MAX_CHARS = 1024 * 1024

export type InboxReplyArgs = {
  messageId?: string
  mailbox?: string
  runId?: string
  worktree?: InboxWorktree
  /** Only worker questions still waiting for an answer, read or not. */
  pendingQuestions?: boolean
  /** SQLite's LIMIT: a negative one is no limit. */
  limit: number
  /** Only mail older than this sequence. */
  beforeSequence?: number
}

export type InboxReplyMessage = Omit<MessageRow, 'answer_sender_snapshot' | 'reply_to'> & {
  /** On a worker's `ask` only. */
  question_status?: QuestionState['status']
  question_told?: QuestionState['told']
}

export type InboxReplyPage = { messages: InboxReplyMessage[]; more: boolean }

/** Newest mail first, read or not, without marking it read. A page is never empty while mail remains. */
export function readInboxReply(
  connection: OrchestrationDbConnection,
  { messageId, mailbox, runId, worktree, pendingQuestions, limit, beforeSequence }: InboxReplyArgs,
  worktreeHandles?: readonly string[]
): InboxReplyPage {
  // Why: an `(? IS NULL OR run_id = ?)` predicate hides the sequence indexes and scans the table.
  const filters: string[] = []
  const filterArgs: (string | number)[] = []
  if (messageId !== undefined) {
    filters.push('messages.id = ?')
    filterArgs.push(messageId)
  }
  if (runId !== undefined) {
    filters.push('run_id = ?')
    filterArgs.push(runId)
  }
  if (mailbox !== undefined) {
    filters.push('to_handle = ?')
    filterArgs.push(mailbox)
  }
  if (worktree) {
    // Only the reader thread loads worker history. Never drop the filter on an in-place read.
    if (!worktreeHandles) {
      throw new Error('Worktree inbox history needs an orchestration database file')
    }
    if (!worktreeHandles.length) {
      return { messages: [], more: false }
    }
    const values = JSON.stringify(worktreeHandles)
    filters.push(
      '(from_handle IN (SELECT value FROM json_each(?)) OR to_handle IN (SELECT value FROM json_each(?)))'
    )
    filterArgs.push(values, values)
  }
  if (beforeSequence !== undefined) {
    filters.push('sequence < ?')
    filterArgs.push(beforeSequence)
  }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : ''
  // CROSS JOIN looks up the few pending ids instead of walking all mail for them.
  const from = pendingQuestions
    ? `(${PENDING_QUESTION_IDS_SQL}) CROSS JOIN messages ON id = message_id`
    : 'messages'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MESSAGE_COLUMN_LIST names every column of MessageRow.
  const rows = connection.db
    .prepare(`SELECT ${MESSAGE_COLUMN_LIST} FROM ${from} ${where} ORDER BY sequence DESC LIMIT ?`)
    .iterate(...filterArgs, limit) as Iterable<MessageRow>
  const readQuestionState = questionStateReader(connection)
  const messages: InboxReplyMessage[] = []
  let chars = 0
  for (const row of rows) {
    const {
      answer_sender_snapshot: _answer,
      reply_to: _replyTo,
      ...message
    } = exposeMessageTimestamps(row)
    chars += textLength(message)
    if (messages.length === PAGE_MAX_ROWS || (messages.length > 0 && chars > PAGE_MAX_CHARS)) {
      return { messages, more: true }
    }
    const question = message.type === 'question' ? readQuestionState(message.id) : undefined
    messages.push(
      question
        ? { ...message, question_status: question.status, question_told: question.told }
        : message
    )
  }
  return { messages, more: false }
}

function textLength(message: InboxReplyMessage): number {
  let length = 0
  for (const value of Object.values(message)) {
    length += typeof value === 'string' ? value.length : 0
  }
  return length
}
