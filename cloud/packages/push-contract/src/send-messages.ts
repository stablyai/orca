import { z } from 'zod'
import {
  PushAgentStateSchema,
  PushNotificationSourceSchema
} from './device-registration-messages.js'
import { PUSH_LIMITS } from './push-limits.js'
import { OpaqueIdSchema, SequenceSchema } from './wire-scalars.js'

/** Bounds match the desktop host in src/shared/mobile-push-prompt.ts. No detail: the watch only needs reply ids. */
const PushPromptSchema = z
  .object({
    promptId: z.string().min(1).max(512),
    options: z
      .array(
        z
          .object({
            optionId: z.string().min(1).max(256),
            label: z.string().min(1).max(80),
            role: z.enum(['approve', 'approve-always', 'deny', 'other'])
          })
          .strict()
      )
      .min(1)
      .max(12)
  })
  .strict()

export const PushNotificationSchema = z
  .object({
    // Absent for terminal-bell; printable ASCII only because desktop URL-encoded IDs become APNs collapse headers.
    notificationId: z
      .string()
      .min(1)
      .max(2048)
      .regex(/^[\x20-\x7e]+$/)
      .optional(),
    notificationSeq: SequenceSchema,
    notificationEpoch: OpaqueIdSchema,
    source: PushNotificationSourceSchema,
    sound: z.boolean().optional(),
    kind: z.enum(['alert', 'dismiss']).optional(),
    expiresAt: z.number().int().positive().optional(),
    agentState: PushAgentStateSchema.nullable(),
    title: z.string().min(1).max(PUSH_LIMITS.titleMaxChars),
    body: z.string().max(PUSH_LIMITS.bodyMaxChars),
    worktreeId: z.string().min(1).max(2048).optional(),
    paneKey: z.string().min(1).max(2048).optional(),
    // The workspace's server; mirrors the app's runtime host id (cannot import src/shared).
    category: z.enum(['orca.prompt', 'orca.reply']).optional(),
    replyTarget: z
      .discriminatedUnion('type', [
        z
          .object({
            type: z.literal('terminal'),
            terminal: z.string().min(1).max(2048),
            expectedIncarnationId: z.string().min(1).max(2048)
          })
          .strict(),
        z.object({ type: z.literal('chat'), sessionId: z.string().min(1).max(256) }).strict(),
        z.object({ type: z.literal('bot-item'), itemUid: z.string().min(1).max(256) }).strict(),
        z.object({ type: z.literal('group'), groupId: z.string().min(1).max(256) }).strict()
      ])
      .optional(),
    executionHost: z
      .string()
      .max(2048)
      .regex(/^runtime:[^|\s]+$/)
      .optional(),
    prompt: PushPromptSchema.optional()
  })
  .strict()
  .refine(
    (n) =>
      n.replyTarget === undefined ||
      ((n.kind === undefined || n.kind === 'alert') &&
        Boolean(n.worktreeId && n.paneKey) &&
        n.category === 'orca.reply'),
    { message: 'reply requires a chat alert and category' }
  )
  .refine((n) => n.category !== 'orca.reply' || n.replyTarget !== undefined, {
    message: 'reply category requires a target'
  })
  .refine(
    (notification) => notification.kind !== 'dismiss' || Boolean(notification.notificationId),
    { message: 'dismiss requires notificationId' }
  )
  .refine(
    (notification) => notification.prompt === undefined || notification.category === 'orca.prompt',
    { message: 'prompt requires category' }
  )
  .refine(
    (notification) =>
      notification.kind !== 'dismiss' ||
      (notification.category === undefined && notification.prompt === undefined),
    { message: 'dismiss cannot carry a prompt' }
  )
  .refine(
    (notification) => new TextEncoder().encode(JSON.stringify(notification)).byteLength <= 3000,
    {
      message: 'notification exceeds provider payload budget'
    }
  )

export const PushSendRequestSchema = z
  .object({
    v: z.literal(1),
    // Deduped before the gateway sees it so a repeated id cannot reserve quota twice.
    registrationIds: z
      .array(OpaqueIdSchema)
      .min(1)
      .max(PUSH_LIMITS.maxRegistrationIdsPerSend)
      .transform((ids) => [...new Set(ids)]),
    notification: PushNotificationSchema
  })
  .strict()

export const PushSendStatusSchema = z.enum(['queued', 'dead', 'rate_limited', 'error'])

const ReceiptIdSchema = z.uuid()

export const PushSendResultSchema = z
  .object({
    registrationId: OpaqueIdSchema,
    status: PushSendStatusSchema,
    receiptId: ReceiptIdSchema.optional()
  })
  .strict()

// One optional opaque receipt per registration, in send order. Invalid hints never block delivery.
export function pushReceiptHints(
  header: string | undefined,
  count: number
): (string | undefined)[] {
  if (header === 'request') {
    return Array<string>(count).fill('request')
  }
  const hints = header?.split(',', count + 1)
  if (hints?.length !== count) {
    return []
  }
  return hints.map((hint) => (hint === '-' ? undefined : ReceiptIdSchema.safeParse(hint).data))
}

export type PushNotification = z.infer<typeof PushNotificationSchema>
export type PushSendRequest = z.infer<typeof PushSendRequestSchema>
export type PushSendStatus = z.infer<typeof PushSendStatusSchema>
export type PushSendResult = z.infer<typeof PushSendResultSchema>
