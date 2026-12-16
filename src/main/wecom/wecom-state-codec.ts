// Snapshot schema, parser and file helpers for WeCom's local state file.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export type WeComReplyBinding = {
  wecomBotId: string
  senderUserId?: string
  installationId?: string
  externalId: string
  /** The inbound message id the outbox row delivers for. */
  deliveryId: string
  /** The callback's request id: every reply to this message repeats it. */
  reqId: string
  /** The stream opened inside the reply window; its finish carries the answer when it is still open. */
  streamId?: string
  streamStartedAt?: number
  /** True once the platform acked the placeholder, so finishing it is the cheaper answer. */
  placeholderAccepted?: boolean
  acknowledged?: number
  createdAt: number
}

export type WeComSeenMessage = { wecomBotId: string; msgid: string; seenAt: number }

const ReplyBindingSchema = lazyZodSchema(() =>
  z.object({
    wecomBotId: z.string().min(1),
    senderUserId: z.string().min(1).optional(),
    installationId: z.string().min(1).optional(),
    externalId: z.string().min(1),
    deliveryId: z.string().min(1),
    reqId: z.string().min(1),
    streamId: z.string().min(1).optional(),
    streamStartedAt: z.number().optional(),
    placeholderAccepted: z.boolean().optional(),
    acknowledged: z.int().nonnegative().optional(),
    createdAt: z.number()
  })
)

const SeenMessageSchema = lazyZodSchema(() =>
  z.object({
    wecomBotId: z.string().min(1),
    msgid: z.string().min(1),
    seenAt: z.number()
  })
)

const SnapshotSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    seenMessages: z.array(SeenMessageSchema).default([]),
    replyBindings: z.array(ReplyBindingSchema).default([])
  })
)

export type WeComStateSnapshot = z.infer<typeof SnapshotSchema>

/** Keys are one bot's own ids, so two bots can never collide on a message id. */
export function pairKey(wecomBotId: string, id: string): string {
  return `${wecomBotId}\0${id}`
}

export function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

export function parseSnapshot(raw: string): WeComStateSnapshot | 'corrupt' | 'newer' {
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return 'corrupt'
  }
  const parsed = SnapshotSchema.safeParse(json)
  if (parsed.success) {
    return parsed.data
  }
  const version = typeof json === 'object' && json !== null && 'version' in json ? json.version : 0
  return typeof version === 'number' && version > 1 ? 'newer' : 'corrupt'
}

/** Reads the snapshot, moving an unreadable or newer one aside instead of overwriting it. */
export async function readSnapshotFile(
  filePath: string
): Promise<WeComStateSnapshot | 'missing' | 'unreadable'> {
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error: unknown) {
    if (isEnoent(error)) {
      return 'missing'
    }
    console.warn('[wecom] could not read state; keeping it untouched')
    return 'unreadable'
  }
  const snapshot = parseSnapshot(raw)
  if (typeof snapshot === 'string') {
    try {
      await rename(filePath, `${filePath}.${snapshot}.${randomUUID()}.bak`)
      return 'missing'
    } catch {
      return 'unreadable'
    }
  }
  return snapshot
}

export async function writeSnapshotFile(filePath: string, payload: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 })
    await rename(tmpPath, filePath)
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined)
    throw error
  }
}
