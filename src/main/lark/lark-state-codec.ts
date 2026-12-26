// Snapshot schema, parser and small helpers for the Feishu/Lark local state file.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { isFileMissing } from '../../shared/errors/errno-code'

export type LarkThreadRecord = {
  appId: string
  threadId: string
  rootMessageId: string
  chatId: string
  botId: string
  createdAt: number
  updatedAt: number
  lastHandledCreateTime?: string
  /** A topic in a direct message, not in a group. */
  direct?: boolean
  /** The newest message asked there, still answerable when the topic's first one was recalled. */
  latestMessageId?: string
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
  patchFolded?: boolean
  /** Sent, but Lark's answer isn't known: `messageId` is the request id it went under. */
  unsent?: boolean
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
    lastHandledCreateTime: z.string().optional(),
    direct: z.boolean().optional(),
    latestMessageId: z.string().optional()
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
    patchFolded: z.boolean().optional(),
    unsent: z.boolean().optional()
  })
)

const LarkStateSnapshotSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    threads: z.array(LarkThreadRecordSchema),
    seenPeople: z.array(LarkSeenPersonSchema),
    seenMessages: z.array(LarkSeenMessageSchema),
    questionCards: z.array(z.object({ appId: z.string(), messageId: z.string() })).optional(),
    pendingStatusCards: z.array(z.unknown()).optional()
  })
)

export function pairKey(appId: string, id: string): string {
  return `${appId}\0${id}`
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

/** Keeps an app's newest `max` entries; the size check skips the scan while no app can be over. */
export function capForApp<T extends { appId: string }>(
  map: Map<string, T>,
  appId: string,
  max: number,
  ageOf: (entry: T) => number
): void {
  if (map.size <= max) {
    return
  }
  const own = [...map].filter(([, entry]) => entry.appId === appId)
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
    // Older snapshots stored reply targets alongside expiring delivery receipts.
    rest.seenMessages = rest.seenMessages.filter(({ appId, messageId }) => {
      if (!messageId.startsWith('q:')) {
        return true
      }
      rest.questionCards ??= []
      rest.questionCards.push({ appId, messageId: messageId.slice(2) })
      return false
    })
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

export function latestSeenAt(entries: Iterable<{ appId: string; seenAt: number }>, appId: string) {
  let latest: number | undefined
  for (const entry of entries) {
    if (entry.appId === appId && (latest === undefined || entry.seenAt > latest)) {
      latest = entry.seenAt
    }
  }
  return latest
}

export function deleteMatching<T>(map: Map<string, T>, matches: (entry: T) => boolean): number {
  const before = map.size
  for (const [key, entry] of map) {
    if (matches(entry)) {
      map.delete(key)
    }
  }
  return before - map.size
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
    if (isFileMissing(error)) {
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
  questionCards?: { appId: string; messageId: string }[]
  pendingStatusCards: LarkPendingStatusCard[]
}): string {
  return JSON.stringify({
    version: 1,
    threads: [...snapshot.threads],
    seenPeople: [...snapshot.seenPeople],
    seenMessages: [...snapshot.seenMessages],
    ...(snapshot.questionCards?.length ? { questionCards: snapshot.questionCards } : {}),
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
