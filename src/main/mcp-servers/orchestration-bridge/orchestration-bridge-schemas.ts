// What Codex may ask the orchestration bridge for. Every object is strict: a sender, pane, file, run
// or server the model names is refused rather than dropped.
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { toSafeDisplayLine } from '../../../shared/text/display-text-safety'
import { stripHiddenPromptCharacters } from '../../../shared/text/prompt-hidden-characters'

// What the approval dialog shows in full; a longer message is refused, never shown in part.
const MAX_BODY_CHARACTERS = 1_200
const MAX_BODY_ROWS = 40
const COLUMNS_PER_ROW = 40

export type BridgeErrorCode =
  | 'invalid_argument'
  | 'not_allowed'
  | 'session_not_live'
  | 'message_not_available'
  | 'request_id_conflict'
  | 'approval_cancelled'
  | 'approval_timeout'
  | 'approval_unavailable'
  | 'approval_pending'
  | 'approval_cooling_down'
  | 'client_disconnected'
  | 'audit_unavailable'
  | 'send_failed'
  | 'outcome_unknown'

export class BridgeRefusal extends Error {
  constructor(
    readonly code: BridgeErrorCode,
    message: string
  ) {
    super(message)
  }
}

// Separators and blanks a dialog draws as nothing or as an ordinary space.
const ODD_BLANK = /[\u1680\u2000-\u200a\u2028\u2029\u205f\u2800]/u
// Selectors draw nothing on most characters, so one per ideograph could carry hidden text; the
// Egyptian format controls draw nothing alone. Only the emoji and text styles (VS15, VS16) stay.
// oxlint-disable-next-line no-misleading-character-class -- lone selectors are what this refuses
const SILENT_CODE = /[\u180b-\u180d\u180f\ufe00-\ufe0d\u{13430}-\u{1345f}\u{e0100}-\u{e01ef}]/u
// Private-use, unassigned and object-replacement characters: fonts draw many of them as nothing.
const NO_KNOWN_LOOK = /[\p{Co}\p{Cn}\ufffc]/u
// A digit's style selector shows only in a keycap.
const DIGIT_STYLE = /[0-9#*](?:\ufe0e|\ufe0f(?!\u20e3))/u
const BIDI_MARK = /[\u061c\u200e\u200f]/u

/** Whether the text is free of characters the person approving it would not see. */
const plainText = (value: string): boolean =>
  value.isWellFormed() &&
  !ODD_BLANK.test(value) &&
  !BIDI_MARK.test(value) &&
  !SILENT_CODE.test(value) &&
  !NO_KNOWN_LOOK.test(value) &&
  !DIGIT_STYLE.test(value) &&
  stripHiddenPromptCharacters(value).removed === null

const columnsOf = (text: string): number =>
  Array.from(text).reduce(
    (sum, character) =>
      sum +
      (character === '\t'
        ? 8
        : character > '~' || /[MWm@%]/.test(character)
          ? 2
          : /[A-Zw]/.test(character)
            ? 1.5
            : 1),
    0
  )

/** Dialog rows the text wraps to, by whole words; character widths are guessed on the wide side. */
export function dialogRowsOf(value: string): number {
  let rows = 0
  for (const line of value.split(/\r\n|\r|\n/)) {
    rows += 1
    let used = 0
    for (const word of line.split(/(?<=[ \t])/)) {
      const columns = columnsOf(word)
      if (used > 0 && used + columnsOf(word.trimEnd()) > COLUMNS_PER_ROW) {
        rows += 1
        used = 0
      }
      const extra = Math.ceil(columns / COLUMNS_PER_ROW) - 1
      rows += Math.max(0, extra)
      used = extra > 0 ? columns - extra * COLUMNS_PER_ROW : used + columns
    }
  }
  return rows
}

const Subject = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => plainText(value) && !/[\p{Cc}\u2028\u2029]/u.test(value), {
    error: 'subject must be one line without control or invisible characters'
  })
  .refine((value) => value.trim().length > 0, { error: 'subject must not be blank' })
  .refine((value) => toSafeDisplayLine(value) === value, {
    error: 'subject must read the same on one line: no repeated, leading or trailing spaces'
  })

const Body = z
  .string()
  .min(1)
  .max(MAX_BODY_CHARACTERS, {
    error: `body must be at most ${MAX_BODY_CHARACTERS} characters, so the person can read all of it`
  })
  .refine((value) => plainText(value) && !/(?![\t\n\r])\p{Cc}/u.test(value), {
    error: 'body must not contain control or invisible characters'
  })
  .refine((value) => dialogRowsOf(value) <= MAX_BODY_ROWS, {
    error: `body must fit ${MAX_BODY_ROWS} lines of ${COLUMNS_PER_ROW} columns, so the person can read all of it`
  })
  .refine((value) => value.trim().length > 0, { error: 'body must not be blank' })

const MessageId = z.string().regex(/^msg_[a-f0-9]{8,64}$/)
const RequestId = z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/)
export const BotAddress = z.string().regex(/^bot:[A-Za-z0-9._-]{1,64}$/)

export const ListBotsInput = z.object({}).strict()
export const SendMessageInput = z
  .object({
    to: BotAddress,
    type: z.enum(['question', 'handoff', 'status']),
    subject: Subject,
    body: Body,
    threadId: MessageId.optional(),
    requestId: RequestId
  })
  .strict()
export const ReplyMessageInput = z
  .object({ messageId: MessageId, body: Body, requestId: RequestId })
  .strict()

export type SendMessage = z.infer<typeof SendMessageInput>
export type ReplyMessage = z.infer<typeof ReplyMessageInput>

const REQUEST_ID_RULE =
  'requestId identifies this one message: repeat it only to retry the same message, and use a new one for new text.'

const BODY_RULE = `Keep body within ${MAX_BODY_CHARACTERS} characters and ${MAX_BODY_ROWS} short lines; longer text is refused.`

export const ORCHESTRATION_BRIDGE_TOOLS = [
  {
    name: 'orca_list_bots',
    description: 'Lists the Orca bots this workspace may message, with what each is for.',
    inputSchema: z.toJSONSchema(ListBotsInput),
    annotations: { readOnlyHint: true }
  },
  {
    name: 'orca_send_message',
    description: `Sends one message to an Orca bot from this chat. The person at the computer must approve every message in Orca, so call it only when they want it sent, and wait. ${BODY_RULE} ${REQUEST_ID_RULE}`,
    inputSchema: z.toJSONSchema(SendMessageInput),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }
  },
  {
    name: 'orca_reply_message',
    description: `Replies to a message an allowed Orca bot sent to this chat. The person at the computer must approve every reply in Orca. ${BODY_RULE} ${REQUEST_ID_RULE}`,
    inputSchema: z.toJSONSchema(ReplyMessageInput),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }
  }
]

export const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex')

/** What one approval covers, as an array so no field's text can run into the next. */
export type ApprovalSubject = {
  sessionId: string
  operation: 'send' | 'reply'
  requestId: string
  resolvedTo: string
  type: string
  subject: string
  body: string
}

export function approvalDigest(of: ApprovalSubject): string {
  return sha256Hex(
    JSON.stringify([
      of.sessionId,
      of.operation,
      of.requestId,
      of.resolvedTo,
      of.type,
      of.subject,
      of.body
    ])
  )
}

/** Receipts share one local caller fingerprint, so the key itself carries the session and operation. */
export function receiptRequestId(
  sessionId: string,
  operation: 'send' | 'reply',
  requestId: string
): string {
  return `codex-bridge:${sha256Hex(JSON.stringify([sessionId, operation, requestId]))}`
}
