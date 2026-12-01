import { useSyncExternalStore } from 'react'

const STORAGE_KEY = 'orca.codexVoiceUsage.v1'
const KEEP_DAYS = 400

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

function daysBefore(at: Date, days: number): Date {
  const before = new Date(at)
  before.setDate(before.getDate() - days)
  return before
}

/** Adds one finished call's live time to each local calendar day it spans; the count is per device
 *  because Codex reports no voice minutes. */
export function recordCodexVoiceUsage(startedAt: number, endedAt: number): void {
  if (!(endedAt > startedAt)) {
    return
  }
  const ledger: Record<string, number> = { ...readLedger() }
  for (let from = startedAt; from < endedAt;) {
    const nextMidnight = new Date(from)
    nextMidnight.setHours(24, 0, 0, 0)
    const to = Math.min(endedAt, nextMidnight.getTime())
    const key = dayKey(new Date(from))
    ledger[key] = (ledger[key] ?? 0) + (to - from)
    from = to
  }
  const oldest = dayKey(daysBefore(new Date(endedAt), KEEP_DAYS))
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
      recordCodexVoiceUsage(startedAt, Date.now())
    }
  }
}

export function summarizeCodexVoiceUsage(
  ledger: CodexVoiceUsageLedger,
  now: Date = new Date()
): CodexVoiceUsageSummary {
  const today = dayKey(now)
  const weekStart = dayKey(daysBefore(now, 6))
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
