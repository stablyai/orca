import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { MOBILE_RELAY_STATUSES } from '#shared/remote-runtime/relay/mobile-relay-status'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

// This computer's own view of its Relay link, for "the phone says my computer is not connected". The
// trace bundle only looks back 30 minutes, and people report a drop hours later, often after a restart.
const MAX_ENTRIES = 50
// A retry loop repeats the same few lines; fold them so it cannot push the first cause out.
const REPEAT_SCAN_ENTRIES = 6
const SAVE_DELAY_MS = 1_000
// 50 entries need about 10 KB; anything much larger is not ours.
const MAX_FILE_BYTES = 64 * 1024

const EVENTS = [
  'app-started',
  'computer-woke',
  'status',
  'unavailable',
  'control-closed',
  'control-torn-down',
  'reconnect-failed',
  'phone-attach-failed',
  'other'
] as const
export type RelayHistoryEvent = Exclude<(typeof EVENTS)[number], 'other'>

// The relay names its own errors, so a pattern would let a name through: only codes listed here are kept.
const KNOWN_CODES = new Set<string>([
  ...MOBILE_RELAY_STATUSES,
  'signed_out',
  'not_entitled',
  'identity_changed',
  'rate_limited',
  'clock_skew',
  'network',
  'tls_untrusted',
  'connect_timeout',
  'proxy_policy_unavailable',
  'control_not_active',
  'control_closed',
  'control_closed_before_activation',
  'control_connect_timeout',
  'control_request_timeout',
  'control_rebind_origin_mismatch',
  'control_error_unknown_control_message',
  'control_error_control_operation_failed',
  'control_error_database_transient',
  'control_error_rate_limit_exceeded',
  'probe-unanswered',
  'silence-limit',
  'unopened',
  'slow'
])
const NUMBERED_CODE =
  /^(?:(?:control_closed_)?[1-4]\d{3}|director_(?:token_exchange|assignment)_[1-5]\d{2})$/

function knownCode(code: string): string {
  return KNOWN_CODES.has(code) || NUMBERED_CODE.test(code) ? code : 'other'
}

const RelayHistoryEntrySchema = lazyZodSchema(() =>
  z.object({
    at: z.iso.datetime(),
    event: z.enum(EVENTS).catch('other'),
    code: z.string().transform(knownCode).optional(),
    // Identical repeats fold: `at` is the last one, `firstAt` the first.
    count: z.number().int().positive().optional(),
    firstAt: z.iso.datetime().optional()
  })
)
type RelayHistoryEntry = z.infer<typeof RelayHistoryEntrySchema>

export const RelayHistoryRecordSchema = lazyZodSchema(() =>
  z.object({
    type: z.literal('relay-history'),
    status: z
      .object({ code: z.string().transform(knownCode).optional(), since: z.iso.datetime() })
      .nullable(),
    entries: z.array(RelayHistoryEntrySchema).max(MAX_ENTRIES)
  })
)

let entries: RelayHistoryEntry[] = []
let filePath: string | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let opening: Promise<void> | null = null
let saving = Promise.resolve()

/** Loads what the last run saved, then starts saving. Never called where local diagnostics are off. */
export function openRelayHistory(path: string): Promise<void> {
  opening ??= loadRelayHistory(path).finally(() => {
    opening = null
  })
  return opening
}

async function loadRelayHistory(path: string): Promise<void> {
  recordRelayHistory('app-started')
  let saved: (RelayHistoryEntry | null)[] = []
  try {
    // Left by a run that died while saving.
    await rm(draftPath(path), { force: true })
    if ((await stat(path)).size <= MAX_FILE_BYTES) {
      const file: unknown = JSON.parse(await readFile(path, 'utf8'))
      saved = z.array(RelayHistoryEntrySchema.nullable().catch(null)).parse(file)
    }
  } catch {
    // First run, or a damaged file: start over.
  }
  entries = [...saved.filter((entry) => entry !== null), ...entries].slice(-MAX_ENTRIES)
  filePath = path
  scheduleSave()
}

export function recordRelayHistory(event: RelayHistoryEvent, code?: string): void {
  const at = new Date().toISOString()
  const safeCode = code === undefined ? undefined : knownCode(code)
  if (event === 'status' && currentStatus()?.code === safeCode) {
    return
  }
  // Never folds past a working connection or a restart, so each drop and start keeps its own time.
  const boundary = entries.findLastIndex(
    (entry) => entry.code === 'registered' || entry.event === 'app-started'
  )
  const index = entries.findLastIndex((entry) => entry.event === event && entry.code === safeCode)
  const repeats = index > Math.max(boundary, entries.length - 1 - REPEAT_SCAN_ENTRIES)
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

// Null until this run reports one.
function currentStatus(): { code?: string; since: string } | null {
  const last = entries.findLast(({ event }) => event === 'status' || event === 'app-started')
  return last?.event === 'status' ? { code: last.code, since: last.at } : null
}

/** The bundle's Relay record; null when this computer has no Relay history. */
export function relayHistoryRecord(): Record<string, unknown> | null {
  return entries.length === 0 ? null : { type: 'relay-history', status: currentStatus(), entries }
}

function scheduleSave(): void {
  if (filePath !== null && saveTimer === null) {
    saveTimer = setTimeout(() => void flushRelayHistory(), SAVE_DELAY_MS)
    saveTimer.unref?.()
  }
}

/** Saves what is waiting, one save at a time; quit calls it so the last second is usually kept. */
export async function flushRelayHistory(): Promise<void> {
  if (opening) {
    await opening
  }
  if (filePath !== null && saveTimer !== null) {
    clearTimeout(saveTimer)
    saveTimer = null
    const path = filePath
    saving = saving.then(() => save(path))
  }
  return saving
}

const draftPath = (path: string): string => `${path}.tmp`

async function save(path: string): Promise<void> {
  const draft = draftPath(path)
  try {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(draft, JSON.stringify(entries), { mode: 0o600 })
    await rename(draft, path)
  } catch {
    // Diagnostics must not disturb the relay; the next event tries again.
    await rm(draft, { force: true }).catch(() => {})
  }
}
