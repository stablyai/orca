import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { SettableBotAvatar } from '#shared/rpc-contract/bot-avatar-params'
import { BotAvatarColorSchema } from '#shared/bots/avatars/bot-avatar-color'
import { historyBlock, historyNote } from './history-text'
import { z } from 'zod'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { NATIVE_CHAT_ROLES } from '#shared/native-chat/native-chat-types'
import { redactBotText } from '#shared/bots/sharing/bot-text-scan'

const localPath =
  /(?:file:\/\/|\b[a-z]:[\\/]|\\\\|\/(?:Users|home|root|private|tmp|var|Volumes|mnt|opt|etc)\/|~\/)[^\s"'<>]*/gi

export function portableText(value: string): string {
  return redactBotText(value).text.replace(localPath, '[local path]')
}

const text = lazyZodSchema(() =>
  z
    .string()
    .max(2_000_000)
    .refine((value) => !value.includes('\0') && portableText(value) === value)
)

const id = lazyZodSchema(() => z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/))

const label = lazyZodSchema(() =>
  text.refine((value) => value.length > 0 && value.length <= 256 && !/[\r\n]/.test(value))
)

const message = lazyZodSchema(() =>
  z
    .object({
      role: z.enum(NATIVE_CHAT_ROLES),
      observedAt: z.number().int().nonnegative(),
      blocks: z.array(text).max(1024),
      attachments: z
        .array(
          z
            .object({
              name: label,
              base64: z.string().max(8388608),
              digest: z.string().regex(/^[a-f0-9]{64}$/)
            })
            .strict()
        )
        .max(128)
        .optional()
    })
    .strict()
)

export const portableChat = lazyZodSchema(() =>
  z
    .object({
      id,
      title: text,
      summary: text,
      messages: z.array(message).max(50000)
    })
    .strict()
)

export function portableMessages(
  items: readonly AgentJournalRenderItem[]
): z.infer<typeof message>[] {
  return items.flatMap<z.infer<typeof message>>(({ body, observedAt, shortened }) => {
    if (shortened) {
      throw new Error('Load the complete history before moving this chat.')
    }
    if (body.kind !== 'message') {
      const note = historyNote(body)
      return note === null
        ? []
        : [
            {
              role: body.kind === 'tool-call' || body.kind === 'diff' ? 'tool' : 'system',
              observedAt,
              blocks: [portableText(note)]
            }
          ]
    }
    return [
      {
        role: body.role,
        observedAt,
        blocks: body.blocks.map((block) => portableText(historyBlock(block)))
      }
    ]
  })
}

export function portableFile(path: string): boolean {
  if (path === 'SOUL.md' || path === 'MEMORY.md') {
    return true
  }
  const parts = path.split('/')
  return (
    path.length <= 240 &&
    parts.length <= 12 &&
    /^(memory|skills)$/.test(parts[0]) &&
    parts.length > 1 &&
    parts.every(
      (part) =>
        /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(part) &&
        !/[. ]$|^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)|secret|credential|password|token|^auth\.|^id_(rsa|ed25519)|\.(?:lock|tmp|swp|pem|p12|key|db|sqlite)$|^(vault|node_modules|sessions|logs)$/i.test(
          part
        )
    )
  )
}

const bundle = lazyZodSchema(() =>
  z
    .object({
      version: z.literal(1),
      transferId: z.string().uuid(),
      source: id,
      target: id,
      scope: z.enum(['bot', 'chat']),
      bot: z
        .object({
          id,
          name: label,
          purpose: text,
          agent: id,
          model: label.optional(),
          avatar: SettableBotAvatar.optional(),
          avatarColor: BotAvatarColorSchema.optional()
        })
        .strict(),
      files: z.array(z.object({ path: z.string().refine(portableFile), text }).strict()).max(2048),
      chats: z.array(portableChat).max(512)
    })
    .strict()
)

export type MigrationBundle = z.infer<typeof bundle>

export function readBundle(raw: string, source: string, target: string): MigrationBundle {
  if (Buffer.byteLength(raw) > 8 * 1024 * 1024) {
    throw new Error('Migration exceeds 8 MiB.')
  }
  const result = bundle.safeParse(JSON.parse(raw))
  if (!result.success) {
    throw new Error('Invalid migration bundle.')
  }
  const data = result.data
  if (
    source === target ||
    data.source !== source ||
    data.target !== target ||
    (data.scope === 'chat' && data.chats.length !== 1) ||
    new Set(data.chats.map((c) => c.id)).size !== data.chats.length ||
    new Set(data.files.map((f) => f.path.normalize('NFC').toLowerCase())).size !== data.files.length
  ) {
    throw new Error('Invalid migration destination or duplicate content.')
  }
  return data
}
