import { useSyncExternalStore } from 'react'

const STORAGE_KEY = 'orca.codexVoiceUsage.v1'
const KEEP_DAYS = 400
const MS_PER_DAY = 86_400_000

/** Live call time per local calendar day, in milliseconds. */
export type CodexVoiceUsageLedger = Readonly<Record<string, number>>

export type CodexVoiceUsageSummary = { todayMs: number; last7DaysMs: number; totalMs: number }

const EMPTY: CodexVoiceUsageLedger = {}
const listeners = new Set<() => void>()
let cached: CodexVoiceUsageLedger | null = null

function dayKey(at: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
}

function readLedger(): CodexVoiceUsageLedger {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}')
    if (typeof parsed !== 'object' || parsed === null) {
      return EMPTY
    }
    const ledger: Record<string, number> = {}
    for (const [day, ms] of Object.entries(parsed)) {
      if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) {
        ledger[day] = ms
      }
    }
    return ledger
  } catch {
    return EMPTY
  }
}

function notify(): void {
  cached = null
  for (const listener of listeners) {
    listener()
  }
}

/** Adds one finished call's live time; the count is per device because Codex reports no voice minutes. */
export function recordCodexVoiceUsage(durationMs: number, now: Date = new Date()): void {
  if (!(durationMs > 0)) {
    return
  }
  const ledger: Record<string, number> = { ...readLedger() }
  const key = dayKey(now)
  ledger[key] = (ledger[key] ?? 0) + durationMs
  const oldest = dayKey(new Date(now.getTime() - KEEP_DAYS * MS_PER_DAY))
  for (const day of Object.keys(ledger)) {
    if (day < oldest) {
      delete ledger[day]
    }
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(ledger))
  } catch {
    // Storage may be blocked; the count is a convenience, never a reason to fail a call.
  }
  notify()
}

/** Starts timing a live call; the returned stop records it once. */
export function startCodexVoiceUsageClock(): () => void {
  const startedAt = Date.now()
  let stopped = false
  return () => {
    if (!stopped) {
      stopped = true
      recordCodexVoiceUsage(Date.now() - startedAt)
    }
  }
}

export function summarizeCodexVoiceUsage(
  ledger: CodexVoiceUsageLedger,
  now: Date = new Date()
): CodexVoiceUsageSummary {
  const today = dayKey(now)
  const weekStart = dayKey(new Date(now.getTime() - 6 * MS_PER_DAY))
  let last7DaysMs = 0
  let totalMs = 0
  for (const [day, ms] of Object.entries(ledger)) {
    totalMs += ms
    if (day >= weekStart && day <= today) {
      last7DaysMs += ms
    }
  }
  return { todayMs: ledger[today] ?? 0, last7DaysMs, totalMs }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent): void => {
    if (event.key === STORAGE_KEY) {
      notify()
    }
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

function snapshot(): CodexVoiceUsageLedger {
  cached ??= readLedger()
  return cached
}

export function useCodexVoiceUsageLedger(): CodexVoiceUsageLedger {
  return useSyncExternalStore(subscribe, snapshot, () => EMPTY)
}
