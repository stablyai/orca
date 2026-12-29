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
  const list = (value: unknown): Record<string, unknown>[] =>
    Array.isArray(value) ? value.filter(isRecord) : []
  return {
    version: WECOM_STATE_VERSION,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: state readers validate every field they use.
    seenMessages: list(parsed.seenMessages) as WeComSeenMessage[],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: state readers validate every field they use.
    seenPeople: list(parsed.seenPeople) as WeComSeenPerson[],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: state readers validate every field they use.
    places: list(parsed.places) as WeComPlaceRecord[]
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
