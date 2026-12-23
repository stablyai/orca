import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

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

const RelayHistoryEntrySchema = lazyZodSchema(() =>
  z.object({
    at: z.iso.datetime(),
    event: z.string().regex(CODE),
    code: z.string().regex(CODE).optional(),
    // Identical repeats fold: `at` is the last one, `firstAt` the first.
    count: z.number().int().positive().optional(),
    firstAt: z.iso.datetime().optional()
  })
)
type RelayHistoryEntry = z.infer<typeof RelayHistoryEntrySchema>

let entries: RelayHistoryEntry[] = []
let status: { code: string; since: string } | null = null
let filePath: string | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let saving = Promise.resolve()

/** Loads what the last run saved, then starts saving. Never called where local diagnostics are off. */
export async function openRelayHistory(path: string): Promise<void> {
  recordRelayHistory('app-started')
  let saved: RelayHistoryEntry[] = []
  try {
    saved = z.array(RelayHistoryEntrySchema).parse(JSON.parse(await readFile(path, 'utf8')))
  } catch {
    // First run, or a damaged file: start over.
  }
  entries = [...saved, ...entries].slice(-MAX_ENTRIES)
  filePath = path
  scheduleSave()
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
  scheduleSave()
}

/** The bundle's Relay record; null when this computer has no Relay history. */
export function relayHistoryRecord(): Record<string, unknown> | null {
  return entries.length === 0 ? null : { type: 'relay-history', status, entries }
}

function scheduleSave(): void {
  if (filePath !== null && saveTimer === null) {
    saveTimer = setTimeout(() => void flushRelayHistory(), SAVE_DELAY_MS)
    saveTimer.unref?.()
  }
}

/** Saves what is waiting; quit calls it so the last second is not lost. One save at a time. */
export function flushRelayHistory(): Promise<void> {
  if (filePath !== null && saveTimer !== null) {
    clearTimeout(saveTimer)
    saveTimer = null
    const path = filePath
    saving = saving.then(() => save(path))
  }
  return saving
}

async function save(path: string): Promise<void> {
  const draft = `${path}.${process.pid}.tmp`
  try {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(draft, JSON.stringify(entries), { mode: 0o600 })
    await rename(draft, path)
  } catch {
    // Diagnostics must not disturb the relay; the next event tries again.
  }
}
