import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { writeFileAtomically } from '../filesystem/atomic-file-publication'

// This computer's own view of its Relay link, for "the phone says my computer is not connected". The
// trace bundle only looks back 30 minutes, and people report a drop hours later, often after a restart.
const MAX_ENTRIES = 50
// A retry loop repeats the same few lines; fold them so it cannot push the first cause out.
const REPEAT_SCAN_ENTRIES = 6
const SAVE_DELAY_MS = 1_000
// Fixed codes and numbers only: an address, a name or a server's free text never gets in.
const CODE = /^[a-z0-9_-]{1,64}$/

export type RelayHistoryEvent =
  | 'app-started'
  | 'computer-woke'
  | 'status'
  | 'unavailable'
  | 'control-closed'
  | 'control-torn-down'
  | 'reconnect-failed'
  | 'phone-attach-failed'

type RelayHistoryEntry = {
  at: string
  event: string
  code?: string
  /** Identical repeats fold: `at` is the last one, `firstAt` the first. */
  count?: number
  firstAt?: string
}

let entries: RelayHistoryEntry[] = []
let status: { code: string; since: string } | null = null
let filePath: string | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null

/** Loads what the last run saved and starts saving. Never called where local diagnostics are off. */
export function openRelayHistory(path: string): void {
  filePath = path
  try {
    const saved: unknown = JSON.parse(readFileSync(path, 'utf8'))
    entries = Array.isArray(saved) ? saved.filter(isEntry).slice(-MAX_ENTRIES) : []
  } catch {
    entries = []
  }
  recordRelayHistory('app-started')
}

export function recordRelayHistory(event: RelayHistoryEvent, code?: string): void {
  const at = new Date().toISOString()
  const safeCode = code === undefined || CODE.test(code) ? code : 'other'
  if (event === 'status' && safeCode !== undefined) {
    if (status?.code === safeCode) {
      return
    }
    status = { code: safeCode, since: at }
  }
  // Never folds past a working connection, so each drop keeps its own time.
  const connectedAt = entries.findLastIndex((entry) => entry.code === 'registered')
  const index = entries.findLastIndex((entry) => entry.event === event && entry.code === safeCode)
  const repeats = index > Math.max(connectedAt, entries.length - 1 - REPEAT_SCAN_ENTRIES)
  const [prior] = repeats ? entries.splice(index, 1) : []
  entries.push({
    at,
    event,
    ...(safeCode === undefined ? {} : { code: safeCode }),
    ...(prior ? { count: (prior.count ?? 1) + 1, firstAt: prior.firstAt ?? prior.at } : {})
  })
  entries = entries.slice(-MAX_ENTRIES)
  if (filePath !== null && saveTimer === null) {
    saveTimer = setTimeout(save, SAVE_DELAY_MS)
    saveTimer.unref?.()
  }
}

/** The bundle's Relay record; null when this computer has no Relay history. */
export function relayHistoryRecord(): Record<string, unknown> | null {
  return entries.length === 0 ? null : { type: 'relay-history', status, entries }
}

function save(): void {
  saveTimer = null
  if (filePath === null) {
    return
  }
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileAtomically(filePath, JSON.stringify(entries), { mode: 0o600 })
  } catch {
    // Diagnostics must not disturb the relay; the next event tries again.
  }
}

function isEntry(value: unknown): value is RelayHistoryEntry {
  if (value === null || typeof value !== 'object') {
    return false
  }
  const entry = value as Partial<RelayHistoryEntry>
  return (
    typeof entry.at === 'string' &&
    typeof entry.event === 'string' &&
    CODE.test(entry.event) &&
    (entry.code === undefined || (typeof entry.code === 'string' && CODE.test(entry.code)))
  )
}
