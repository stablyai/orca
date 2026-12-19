import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import {
  INBOX_HISTORY_PAGE_MAX_BYTES,
  type InboxHistoryPageInfo
} from '../../../../../shared/orchestration/inbox-history-page'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'
import type { MessageRow } from '../orchestration-records'
import { exposeMessageTimestamps } from '../utc-timestamp'

const CursorSchema = lazyZodSchema(() =>
  z
    .object({
      version: z.literal(1),
      terminal: z.string().nullable(),
      run: z.string().nullable(),
      throughSequence: z.number().int().positive().safe(),
      throughId: z.string().min(1),
      beforeSequence: z.number().int().positive().safe()
    })
    .strict()
)

type Cursor = z.infer<typeof CursorSchema>
type HistoryMessage = Omit<MessageRow, 'answer_sender_snapshot' | 'reply_to'>
type Scope = { terminal?: string; run?: string }
type Page = { messages: HistoryMessage[]; count: number; pagination: InboxHistoryPageInfo }

function encodeCursor(cursor: Cursor): string {
  const encoded = Buffer.from(JSON.stringify(cursor)).toString('base64url')
  if (encoded.length > 4_096) {
    throw new OrchestrationError(
      'invalid_argument',
      'This mailbox identity is too long for an inbox history cursor.'
    )
  }
  return encoded
}

function decodeCursor(value: string, scope: Scope): Cursor {
  let cursor: Cursor
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) {
      throw new Error('Invalid encoding')
    }
    cursor = CursorSchema.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')))
  } catch {
    throw new OrchestrationError(
      'invalid_argument',
      'Invalid inbox history cursor. Start a new page with --page-size.'
    )
  }
  if (
    cursor.terminal !== (scope.terminal ?? null) ||
    cursor.run !== (scope.run ?? null) ||
    cursor.beforeSequence > cursor.throughSequence
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      'Keep the same --terminal and --run when continuing inbox history.'
    )
  }
  return cursor
}

function scopeQuery(scope: Scope): { where: string; args: string[] } {
  const clauses: string[] = []
  const args: string[] = []
  if (scope.run !== undefined) {
    clauses.push('run_id = ?')
    args.push(scope.run)
  }
  if (scope.terminal !== undefined) {
    clauses.push('to_handle = ?')
    args.push(scope.terminal)
  }
  return { where: clauses.length ? `${clauses.join(' AND ')} AND ` : '', args }
}

function publicMessage(row: MessageRow): HistoryMessage {
  const {
    answer_sender_snapshot: _answer,
    reply_to: _replyTo,
    ...message
  } = exposeMessageTimestamps(row)
  return message
}

/** Sequence-bounded history only: no delivery/read mutations and no transaction held between pages. */
export function readInboxHistoryPage(
  db: OrchestrationDb,
  scope: Scope,
  request: { size: number; cursor?: string }
): Page {
  const { where, args } = scopeQuery(scope)
  const saved = request.cursor === undefined ? null : decodeCursor(request.cursor, scope)
  const head =
    saved ??
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT aliases the messages sequence and id columns to the cursor anchor fields.
    (db.db
      .prepare(
        `SELECT sequence AS throughSequence, id AS throughId FROM messages WHERE ${where}1 ORDER BY sequence DESC LIMIT 1`
      )
      .get(...args) as Pick<Cursor, 'throughSequence' | 'throughId'> | undefined)
  if (saved) {
    const anchor = db.db
      .prepare('SELECT id FROM messages WHERE sequence = ?')
      .get(saved.throughSequence)
    if (anchor?.id !== saved.throughId) {
      throw new OrchestrationError(
        'invalid_argument',
        'This inbox history cursor has expired. Start a new page with --page-size.'
      )
    }
  }
  const throughSequence = head?.throughSequence ?? 0
  const pagination: InboxHistoryPageInfo = {
    version: 1,
    throughSequence,
    nextCursor: null,
    hasMore: false,
    consistency: 'bounded-live-read'
  }
  const page: Page = { messages: [], count: 0, pagination }
  if (!head) {
    return page
  }
  const cursor: Cursor = {
    version: 1,
    terminal: scope.terminal ?? null,
    run: scope.run ?? null,
    throughSequence,
    throughId: head.throughId,
    beforeSequence: saved?.beforeSequence ?? throughSequence
  }
  const bound = saved ? 'sequence < ?' : 'sequence <= ?'
  const rows = db.db
    .prepare(`SELECT * FROM messages WHERE ${where}${bound} ORDER BY sequence DESC LIMIT ?`)
    .iterate(...args, cursor.beforeSequence, request.size + 1)
  // Reserve the whole cursor and count fields before admitting message bytes.
  let bytes = Buffer.byteLength(JSON.stringify(page), 'utf8') + encodeCursor(cursor).length + 128
  for (const value of rows) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * returns the messages schema.
    const message = publicMessage(value as MessageRow)
    const size = Buffer.byteLength(JSON.stringify(message), 'utf8') + 1
    if (page.messages.length === request.size || bytes + size > INBOX_HISTORY_PAGE_MAX_BYTES) {
      if (page.messages.length === 0) {
        throw new OrchestrationError(
          'invalid_argument',
          `Message ${message.id} is too large for an inbox history page; no history was skipped.`
        )
      }
      pagination.hasMore = true
      pagination.nextCursor = encodeCursor({
        ...cursor,
        beforeSequence: page.messages.at(-1)!.sequence
      })
      break
    }
    page.messages.push(message)
    bytes += size
  }
  page.count = page.messages.length
  return page
}
