import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import type { ChatAgentWatchdogRecord } from './chat-agent-watchdog-types'

const STORE_FILE = 'chat-agent-watchdog.json'
const STORE_VERSION = 1

type StoredFile = { version: number; records: Record<string, ChatAgentWatchdogRecord> }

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

/** Each chat pane's watchdog record, kept across Orca restarts so a pending resume or an exit is not lost. */
export function loadChatAgentWatchdogRecords(
  userDataPath: string
): [string, ChatAgentWatchdogRecord][] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(userDataPath, STORE_FILE), 'utf8'))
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

export function saveChatAgentWatchdogRecords(
  userDataPath: string,
  records: ReadonlyMap<string, ChatAgentWatchdogRecord>
): void {
  const file: StoredFile = { version: STORE_VERSION, records: Object.fromEntries(records) }
  try {
    writeFileAtomically(join(userDataPath, STORE_FILE), JSON.stringify(file), { mode: 0o600 })
  } catch {
    // A full or read-only disk loses only what an Orca restart would remember.
  }
}
