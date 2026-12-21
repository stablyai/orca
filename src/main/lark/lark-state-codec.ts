// Snapshot schema, parser and small helpers for the Feishu/Lark local state file.
import { larkConversationExternalId } from './lark-message-text'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export type LarkThreadRecord = {
  appId: string
  threadId: string
  rootMessageId: string
  chatId: string
  botId: string
  createdAt: number
  updatedAt: number
  lastHandledCreateTime?: string
}

export type LarkSeenPerson = {
  appId: string
  openId: string
  name: string
  lastSeenAt: number
  dmChatId?: string
}

export type LarkPendingStatusCard = {
  appId: string
  externalId: string
  messageId: string
  deliveryIds: string[]
  createdAt: number
  patchedAnswerDeliveryId?: string
  patchConfirmed?: boolean
  singleCard?: boolean
  singleCardTurnId?: number
  singleCardTurnEnded?: boolean
  singleCardReplies?: {
    id: string
    ids: string[]
    text: string
    pending?: boolean
    root?: string
  }[]
  singleCardRoot?: string
  pendingFinal?: string
  singleCardStatus?: string
  singleCardAsker?: string
  singleCardNotified?: boolean
  patchFolded?: boolean
}

const LarkThreadRecordSchema = lazyZodSchema(() =>
  z.object({
    appId: z.string(),
    threadId: z.string(),
    rootMessageId: z.string(),
    chatId: z.string(),
    botId: z.string(),
    createdAt: z.number(),
    updatedAt: z.number(),
    lastHandledCreateTime: z.string().optional()
  })
)

const LarkSeenPersonSchema = lazyZodSchema(() =>
  z.object({
    appId: z.string(),
    openId: z.string(),
    name: z.string(),
    lastSeenAt: z.number(),
    dmChatId: z.string().optional()
  })
)

const LarkSeenMessageSchema = lazyZodSchema(() =>
  z.object({
    appId: z.string(),
    messageId: z.string(),
    seenAt: z.number()
  })
)

const LarkPendingStatusCardSchema = lazyZodSchema(() =>
  z.object({
    appId: z.string(),
    externalId: z.string(),
    messageId: z.string(),
    deliveryIds: z.array(z.string()),
    createdAt: z.number(),
    patchedAnswerDeliveryId: z.string().optional(),
    patchConfirmed: z.boolean().optional(),
    singleCard: z.boolean().optional(),
    singleCardTurnId: z.number().optional(),
    singleCardTurnEnded: z.boolean().optional(),
    singleCardReplies: z
      .array(
        z.object({
          id: z.string(),
          ids: z.array(z.string()),
          text: z.string(),
          pending: z.boolean().optional(),
          root: z.string().optional()
        })
      )
      .optional(),
    singleCardRoot: z.string().optional(),
    pendingFinal: z.string().optional(),
    singleCardStatus: z.string().optional(),
    singleCardAsker: z.string().optional(),
    singleCardNotified: z.boolean().optional(),
    patchFolded: z.boolean().optional()
  })
)

const LarkStateSnapshotSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    threads: z.array(LarkThreadRecordSchema),
    seenPeople: z.array(LarkSeenPersonSchema),
    seenMessages: z.array(LarkSeenMessageSchema),
    pendingStatusCards: z.array(z.unknown()).optional()
  })
)

export function pairKey(appId: string, id: string): string {
  return `${appId}\0${id}`
}

export const MAX_ACTIVE_SINGLE_CARDS = 500
export function needsSingleCardSlot(card: LarkPendingStatusCard) {
  return (
    hasPendingHandoff(card) ||
    Boolean(
      card.singleCard &&
      (card.pendingFinal !== undefined ||
        card.singleCardReplies?.some((r) => r.pending) ||
        !card.patchConfirmed ||
        (card.singleCardTurnId !== undefined && !card.singleCardTurnEnded))
    )
  )
}

export function hasPendingHandoff(card: LarkPendingStatusCard) {
  return Boolean(card.singleCardRoot || card.singleCardReplies?.some((r) => r.root))
}

export function clonePendingStatusCard(
  card: LarkPendingStatusCard,
  dedupeDeliveries = false
): LarkPendingStatusCard {
  return {
    ...card,
    deliveryIds: dedupeDeliveries ? [...new Set(card.deliveryIds)] : [...card.deliveryIds]
  }
}

export function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

// 已确认交接只能靠原卡和话题恢复，独立保留到交接结束。
export function capThreads(
  threads: Map<string, LarkThreadRecord>,
  appId: string,
  cards: Map<string, LarkPendingStatusCard>
) {
  const max = 1000
  if (threads.size <= max) {
    return
  }
  const active = new Set([...cards.values()].filter(needsSingleCardSlot).map((c) => c.externalId))
  capForApp(
    threads,
    appId,
    max,
    (t) => t.updatedAt,
    (t) => active.has(larkConversationExternalId(t.appId, t.threadId))
  )
}

export function capPendingCards(cards: Map<string, LarkPendingStatusCard>, appId: string) {
  capForApp(cards, appId, 500, (c) => c.createdAt, needsSingleCardSlot)
}

/** Keeps an app's newest `max` entries; the size check skips the scan while no app can be over. */
export function capForApp<T extends { appId: string }>(
  map: Map<string, T>,
  appId: string,
  max: number,
  ageOf: (entry: T) => number,
  keep?: (entry: T) => boolean
): void {
  if (map.size <= max) {
    return
  }
  const own = [...map].filter(([, entry]) => entry.appId === appId && !keep?.(entry))
  own.sort((a, b) => ageOf(b[1]) - ageOf(a[1]))
  for (const [key] of own.slice(max)) {
    map.delete(key)
  }
}

export type LarkStateSnapshot = Omit<
  z.infer<typeof LarkStateSnapshotSchema>,
  'pendingStatusCards'
> & {
  pendingStatusCards?: LarkPendingStatusCard[]
}

export function parseSnapshot(raw: string): LarkStateSnapshot | 'corrupt' | 'newer' {
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return 'corrupt'
  }
  const parsed = LarkStateSnapshotSchema.safeParse(json)
  if (parsed.success) {
    const { pendingStatusCards: rawCards, ...rest } = parsed.data
    const validCards = rawCards?.flatMap((entry) => {
      const checked = LarkPendingStatusCardSchema.safeParse(entry)
      if (!checked.success) {
        console.warn('[lark] Skipping malformed pendingStatusCard entry in state snapshot')
        return []
      }
      return [checked.data]
    })
    return {
      ...rest,
      ...(validCards !== undefined ? { pendingStatusCards: validCards } : {})
    }
  }
  const version = typeof json === 'object' && json !== null && 'version' in json ? json.version : 0
  return typeof version === 'number' && version > 1 ? 'newer' : 'corrupt'
}

export function listForApp<T extends { appId: string }>(
  values: Iterable<T>,
  appId: string,
  sortByDesc: (entry: T) => number
): T[] {
  const out: T[] = []
  for (const entry of values) {
    if (entry.appId === appId) {
      out.push({ ...entry })
    }
  }
  out.sort((a, b) => sortByDesc(b) - sortByDesc(a))
  return out
}

export function deleteForApp(map: Map<string, { appId: string }>, appId: string): boolean {
  let changed = false
  for (const [key, entry] of map) {
    if (entry.appId === appId) {
      map.delete(key)
      changed = true
    }
  }
  return changed
}

export async function readSnapshotFile(
  filePath: string
): Promise<
  { status: 'ok'; snapshot: LarkStateSnapshot } | { status: 'missing' | 'backup' | 'error' }
> {
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error) {
    if (isEnoent(error)) {
      return { status: 'missing' }
    }
    console.warn('[lark] Failed to read state file; keeping it untouched:', error)
    return { status: 'error' }
  }
  const snapshot = parseSnapshot(raw)
  if (typeof snapshot === 'string') {
    // Preserve unreadable or newer-version state files instead of overwriting them.
    await rename(filePath, `${filePath}.${snapshot}.bak`)
    return { status: 'backup' }
  }
  return { status: 'ok', snapshot }
}

export function serializeSnapshot(snapshot: {
  threads: Iterable<LarkThreadRecord>
  seenPeople: Iterable<LarkSeenPerson>
  seenMessages: Iterable<{ appId: string; messageId: string; seenAt: number }>
  pendingStatusCards: LarkPendingStatusCard[]
}): string {
  return JSON.stringify({
    version: 1,
    threads: [...snapshot.threads],
    seenPeople: [...snapshot.seenPeople],
    seenMessages: [...snapshot.seenMessages],
    ...(snapshot.pendingStatusCards.length > 0
      ? { pendingStatusCards: snapshot.pendingStatusCards }
      : {})
  })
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
