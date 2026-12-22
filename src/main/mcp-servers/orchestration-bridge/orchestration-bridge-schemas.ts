// What Codex may ask the orchestration bridge for. Every object is strict: a sender, pane, file, run
// or server the model names is refused rather than dropped.
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { toSafeDisplayLine } from '../../../shared/text/display-text-safety'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { stripHiddenPromptCharacters } from '../../../shared/text/prompt-hidden-characters'

// What the approval dialog shows in full; a longer message is refused, never shown in part.
const MAX_BODY_CHARACTERS = 800
const MAX_BODY_ROWS = 20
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
// Marks struck through or drawn around a letter hide it; a keycap's ring is the one kept.
const COVERING_MARK =
  /[\u0334-\u0338\u20d2\u20d3\u20d8-\u20da\u20e5-\u20eb]|(?!\u20e3)\p{Me}|(?<![0-9#*]\ufe0f?)\u20e3/u
// Piled marks run into the lines around them: an accent drawn twice, three accents, or more than
// any script stacks on one letter.
const PILED_MARKS =
  // oxlint-disable-next-line no-misleading-character-class -- lone marks are what this refuses
  /(\p{Mn})\1|[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]{3}|(?:\p{Mn}\p{Mc}*){6}/u
const BIDI_MARK = /[\u061c\u200e\u200f]/u

/** Whether marks would hide a letter or the lines around it, as a reader sees them drawn. */
export function marksCoverText(value: string): boolean {
  // Composed, since an accent with its own letter is no mark; joiners don't part a pile.
  const drawn = value.normalize('NFC').replace(/[\u200c\u200d]/g, '')
  return COVERING_MARK.test(drawn) || PILED_MARKS.test(drawn)
}

/** Whether the text is free of characters the person approving it would not see. */
const plainText = (value: string): boolean =>
  value.isWellFormed() &&
  !ODD_BLANK.test(value) &&
  !BIDI_MARK.test(value) &&
  !SILENT_CODE.test(value) &&
  !NO_KNOWN_LOOK.test(value) &&
  !DIGIT_STYLE.test(value) &&
  !marksCoverText(value) &&
  stripHiddenPromptCharacters(value).removed === null

// Long dashes, Arabic ligatures, cuneiform, hieroglyphs and a few signs: one alone is up to nine columns wide.
const VERY_WIDE =
  /[\u0bf5\u0c60\u0f12\u0fd0\u102a\u17d8\u2e3a\u2e3b\ua9c1-\ua9c5\ufd50-\ufdff\u{100c6}\u{100cc}-\u{100ce}\u{11310}\u{13000}-\u{1342f}\u{11fc0}-\u{11fff}\u{12000}-\u{1254f}]/u

const columnsOf = (text: string): number =>
  Array.from(text).reduce(
    (sum, character) =>
      sum +
      (character === '\t'
        ? 8
        : VERY_WIDE.test(character)
          ? 9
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

const Subject = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(200)
    .refine((value) => plainText(value) && !/[\p{Cc}\u2028\u2029]/u.test(value), {
      error: 'subject must be one line without control, invisible or overlapping characters'
    })
    .refine((value) => value.trim().length > 0, { error: 'subject must not be blank' })
    .refine((value) => toSafeDisplayLine(value) === value.replace(/[\u00a0\u202f\u3000]/g, ' '), {
      error: 'subject must read the same on one line: no repeated, leading or trailing spaces'
    })
)

const Body = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(MAX_BODY_CHARACTERS, {
      error: `body must be at most ${MAX_BODY_CHARACTERS} characters, so the person can read all of it`
    })
    .refine((value) => plainText(value) && !/(?![\t\n\r])\p{Cc}/u.test(value), {
      error: 'body must not contain control, invisible or overlapping characters'
    })
    .refine((value) => dialogRowsOf(value) <= MAX_BODY_ROWS, {
      error: `body must fit ${MAX_BODY_ROWS} lines of ${COLUMNS_PER_ROW} columns, so the person can read all of it`
    })
    .refine((value) => value.trim().length > 0, { error: 'body must not be blank' })
)

const MessageId = lazyZodSchema(() => z.string().regex(/^msg_[a-f0-9]{8,64}$/))
const RequestId = lazyZodSchema(() => z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/))
export const BotAddress = lazyZodSchema(() => z.string().regex(/^bot:[A-Za-z0-9._-]{1,64}$/))

export const ListBotsInput = lazyZodSchema(() => z.object({}).strict())
export const SendMessageInput = lazyZodSchema(() =>
  z
    .object({
      to: BotAddress,
      type: z.enum(['question', 'handoff', 'status']),
      subject: Subject,
      body: Body,
      threadId: MessageId.optional(),
      requestId: RequestId
    })
    .strict()
)
export const ReplyMessageInput = lazyZodSchema(() =>
  z.object({ messageId: MessageId, body: Body, requestId: RequestId }).strict()
)

export type SendMessage = z.infer<typeof SendMessageInput>
export type ReplyMessage = z.infer<typeof ReplyMessageInput>

/** The input, or a refusal that names its first fault. */
export function parsed<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input)
  if (!result.success) {
    const { path, message } = result.error.issues[0]!
    throw new BridgeRefusal(
      'invalid_argument',
      [path.join('.'), message].filter(Boolean).join(': ')
    )
  }
  return result.data
}

const REQUEST_ID_RULE =
  'requestId identifies this one message: repeat it only to retry the same message, and use a new one for new text.'

const BODY_RULE = `Keep body within ${MAX_BODY_CHARACTERS} characters and ${MAX_BODY_ROWS} lines; longer text is refused. A line holds ${COLUMNS_PER_ROW} columns and then wraps into another; capitals and characters such as Chinese or emoji take about two.`

export const orchestrationBridgeTools = () => [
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
