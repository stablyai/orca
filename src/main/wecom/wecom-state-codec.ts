// Reading and writing the WeCom state file (wecom-state.json): seen messages, seen people, places.
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'

export const WECOM_STATE_VERSION = 1

export type WeComSeenMessage = { wecomBotId: string; msgId: string; seenAt: number }
export type WeComSeenPerson = { wecomBotId: string; userId: string; lastSeenAt: number }
/** Where a conversation is, so a reply that outlives its callback can still be sent. */
export type WeComPlaceRecord = {
  wecomBotId: string
  externalId: string
  chatType: 'single' | 'group'
  /** A group's `chatid`, or the person's userid in a direct message. */
  target: string
  updatedAt: number
}

export type WeComStateSnapshot = {
  version: typeof WECOM_STATE_VERSION
  seenMessages: WeComSeenMessage[]
  seenPeople: WeComSeenPerson[]
  places: WeComPlaceRecord[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object'

const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const isAt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

/** A record with an unusable field is dropped, never cast into the typed snapshot. */
const list = <T>(value: unknown, read: (raw: Record<string, unknown>) => T | null): T[] =>
  Array.isArray(value)
    ? value
        .filter(isRecord)
        .map(read)
        .filter((entry): entry is T => entry !== null)
    : []

const readSeenMessage = (raw: Record<string, unknown>): WeComSeenMessage | null =>
  isText(raw.wecomBotId) && isText(raw.msgId) && isAt(raw.seenAt)
    ? { wecomBotId: raw.wecomBotId, msgId: raw.msgId, seenAt: raw.seenAt }
    : null

const readSeenPerson = (raw: Record<string, unknown>): WeComSeenPerson | null =>
  isText(raw.wecomBotId) && isText(raw.userId) && isAt(raw.lastSeenAt)
    ? { wecomBotId: raw.wecomBotId, userId: raw.userId, lastSeenAt: raw.lastSeenAt }
    : null

const readPlace = (raw: Record<string, unknown>): WeComPlaceRecord | null =>
  isText(raw.wecomBotId) &&
  isText(raw.externalId) &&
  (raw.chatType === 'single' || raw.chatType === 'group') &&
  isText(raw.target) &&
  isAt(raw.updatedAt)
    ? {
        wecomBotId: raw.wecomBotId,
        externalId: raw.externalId,
        chatType: raw.chatType,
        target: raw.target,
        updatedAt: raw.updatedAt
      }
    : null

export function parseWeComState(raw: string): WeComStateSnapshot | 'corrupt' | 'newer' {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return 'corrupt'
  }
  if (!isRecord(parsed) || typeof parsed.version !== 'number') {
    return 'corrupt'
  }
  if (parsed.version > WECOM_STATE_VERSION) {
    return 'newer'
  }
  return {
    version: WECOM_STATE_VERSION,
    seenMessages: list(parsed.seenMessages, readSeenMessage),
    seenPeople: list(parsed.seenPeople, readSeenPerson),
    places: list(parsed.places, readPlace)
  }
}

export function serializeWeComState(snapshot: WeComStateSnapshot): string {
  return JSON.stringify({ ...snapshot, version: WECOM_STATE_VERSION })
}

export async function readWeComStateFile(
  filePath: string
): Promise<
  { status: 'absent' } | { status: 'error'; error: unknown } | { status: 'ok'; raw: string }
> {
  try {
    return { status: 'ok', raw: await readFile(filePath, 'utf8') }
  } catch (error) {
    const code = isRecord(error) ? error.code : undefined
    return code === 'ENOENT'
      ? { status: 'absent' }
      : { status: 'error', error: new Error(`read failed: ${String(code ?? 'unknown')}`) }
  }
}

/** Writes the state file atomically with owner-only permissions. */
export async function writeWeComStateFile(filePath: string, payload: string): Promise<void> {
  const dir = dirname(filePath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  try {
    await chmod(dir, 0o700)
  } catch {}
  const temp = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    const handle = await open(temp, 'wx', 0o600)
    try {
      await handle.writeFile(payload, 'utf8')
      await handle.chmod(0o600)
    } finally {
      await handle.close()
    }
    await rename(temp, filePath)
  } finally {
    await rm(temp, { force: true }).catch(() => undefined)
  }
}
