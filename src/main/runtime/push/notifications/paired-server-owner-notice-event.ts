import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { RelayedOwnerNotice, ServerHost } from './paired-server-owner-notices'

const STALE_MS = 10 * 60_000

export const ServerNoticeStreamMetadata = lazyZodSchema(() =>
  z.object({
    type: z.string(),
    epoch: z.string().optional(),
    lastSeq: z.number().int().nonnegative().optional(),
    notificationEpoch: z.string().optional(),
    notificationSeq: z.number().int().nonnegative().optional()
  })
)

export const ServerNoticeReplay = lazyZodSchema(() =>
  z.object({ notifications: z.array(z.unknown()), epoch: z.string().optional() })
)

const ServerNoticeEvent = lazyZodSchema(() =>
  z.object({
    type: z.string(),
    notificationId: z.string().min(1),
    executionHost: z.unknown().optional(),
    source: z.string().optional(),
    attentionKey: z.string().optional(),
    title: z.string().optional(),
    body: z.string().optional(),
    emittedAt: z.number().optional(),
    notificationSeq: z.number().int().positive().optional(),
    notificationEpoch: z.string().optional(),
    worktreeId: z.string().optional(),
    paneKey: z.string().optional()
  })
)

/** A server's own owner notice: what `dispatchOwnerNotice` sends, never one it relays itself. */
export function readServerOwnerNotice(
  event: unknown,
  executionHost: ServerHost,
  now: number
):
  | (RelayedOwnerNotice & { sequence?: number; epoch?: string; emittedAt?: number })
  | { dismiss: string }
  | null {
  const parsed = ServerNoticeEvent.safeParse(event)
  if (!parsed.success || parsed.data.executionHost !== undefined) {
    return null
  }
  const { type, notificationId: id, title, emittedAt, worktreeId, paneKey } = parsed.data
  if (type === 'dismiss') {
    return { dismiss: id }
  }
  if (
    type !== 'notification' ||
    parsed.data.source !== 'plugin' ||
    parsed.data.attentionKey !== id ||
    !title ||
    (emittedAt !== undefined && now - emittedAt > STALE_MS)
  ) {
    return null
  }
  return {
    id,
    title,
    body: parsed.data.body ?? '',
    sequence: parsed.data.notificationSeq,
    epoch: parsed.data.notificationEpoch,
    emittedAt,
    executionHost,
    ...(worktreeId ? { worktreeId } : {}),
    ...(paneKey ? { paneKey } : {})
  }
}
