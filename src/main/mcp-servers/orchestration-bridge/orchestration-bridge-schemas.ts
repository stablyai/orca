// What Codex may ask the orchestration bridge for. Every object is strict: a sender, pane, file, run
// or server the model names is refused rather than dropped.
import { createHash } from 'node:crypto'
import { z } from 'zod'

export const MAX_MESSAGE_BYTES = 16 * 1024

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
  | 'client_disconnected'
  | 'audit_unavailable'
  | 'send_failed'

export class BridgeRefusal extends Error {
  constructor(
    readonly code: BridgeErrorCode,
    message: string
  ) {
    super(message)
  }
}

// Bidi controls could make the approval dialog show the person other text than is sent.
const BIDI_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u
const plainText = (value: string): boolean => value.isWellFormed() && !BIDI_CONTROLS.test(value)

const Subject = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => plainText(value) && !/[\p{Cc}\u2028\u2029]/u.test(value), {
    error: 'subject must be one line without control characters'
  })
  .refine((value) => value.trim().length > 0, { error: 'subject must not be blank' })

const Body = z
  .string()
  .min(1)
  .max(16_384)
  .refine((value) => plainText(value) && !/(?![\t\n\r])\p{Cc}/u.test(value), {
    error: 'body must not contain control characters'
  })
  .refine((value) => Buffer.byteLength(value, 'utf8') <= MAX_MESSAGE_BYTES, {
    error: 'body must be at most 16 KiB of UTF-8'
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

export const ORCHESTRATION_BRIDGE_TOOLS = [
  {
    name: 'orca_list_bots',
    description: 'Lists the Orca bots this workspace may message, with what each is for.',
    inputSchema: z.toJSONSchema(ListBotsInput),
    annotations: { readOnlyHint: true }
  },
  {
    name: 'orca_send_message',
    description: `Sends one message to an Orca bot from this chat. The person at the computer must approve every message in Orca, so call it only when they want it sent, and wait. ${REQUEST_ID_RULE}`,
    inputSchema: z.toJSONSchema(SendMessageInput),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }
  },
  {
    name: 'orca_reply_message',
    description: `Replies to a message an allowed Orca bot sent to this chat. The person at the computer must approve every reply in Orca. ${REQUEST_ID_RULE}`,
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
