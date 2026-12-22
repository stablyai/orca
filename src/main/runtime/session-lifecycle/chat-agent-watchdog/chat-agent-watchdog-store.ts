import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ChatAgentWatchdogRecord } from './chat-agent-watchdog-types'

const STORE_FILE = 'chat-agent-watchdog.json'
const STORE_VERSION = 1

const PHASES: ReadonlySet<unknown> = new Set(['running', 'exited', 'restarting', 'gave-up'])

function isRecord(value: unknown): value is ChatAgentWatchdogRecord {
  if (!value || typeof value !== 'object' || !('state' in value) || !('seenPtyId' in value)) {
    return false
  }
  const { state, seenPtyId } = value
  return (
    !!state &&
    typeof state === 'object' &&
    'phase' in state &&
    'agent' in state &&
    'attempts' in state &&
    PHASES.has(state.phase) &&
    typeof state.agent === 'string' &&
    Array.isArray(state.attempts) &&
    (seenPtyId === null || typeof seenPtyId === 'string')
  )
}

/** Each chat pane's watchdog record, kept across Orca restarts so a pending resume or an exit is not lost. Null
 *  when the file exists but could not be read: which chats are closed is then unknown. */
export async function loadChatAgentWatchdogRecords(
  userDataPath: string
): Promise<[string, ChatAgentWatchdogRecord][] | null> {
  let raw: string
  try {
    raw = await readFile(join(userDataPath, STORE_FILE), 'utf8')
  } catch (error) {
    return errnoCodeOrUnknown(error) === 'ENOENT' ? [] : null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !('version' in parsed) ||
      parsed.version !== STORE_VERSION ||
      !('records' in parsed) ||
      !parsed.records ||
      typeof parsed.records !== 'object'
    ) {
      return []
    }
    return Object.entries(parsed.records).filter(
      (entry): entry is [string, ChatAgentWatchdogRecord] => isRecord(entry[1])
    )
  } catch {
    return []
  }
}

let saving: Promise<void> = Promise.resolve()

/** Saves in order, each write whole (temp file then rename), so a crash mid-save keeps the last good file. */
export function saveChatAgentWatchdogRecords(
  userDataPath: string,
  records: ReadonlyMap<string, ChatAgentWatchdogRecord>
): void {
  const contents = JSON.stringify({ version: STORE_VERSION, records: Object.fromEntries(records) })
  const target = join(userDataPath, STORE_FILE)
  const temp = `${target}.${process.pid}.tmp`
  saving = saving
    .then(async () => {
      await writeFile(temp, contents, { mode: 0o600 })
      await rename(temp, target)
    })
    .catch(() => {
      // A full or read-only disk loses only what an Orca restart would remember.
    })
}

/** Settles once every save queued so far is written (or failed). */
export function chatAgentWatchdogRecordsSaved(): Promise<void> {
  return saving
}
