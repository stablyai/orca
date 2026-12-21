import { formatUsageLimitResetClock } from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  classifyWindowDuration,
  CODEX_MONTHLY_WINDOW_MINUTES,
  CODEX_SESSION_WINDOW_MINUTES,
  CODEX_WEEKLY_WINDOW_MINUTES,
  type CodexRateLimitWindowsSnapshot,
  type CodexRateWindowSnapshot
} from './codex-rate-limit-window-classification'

// Even a refusal without a usable positive window can invalidate an earlier redemption.
export const codexReadingOwners = new WeakMap<ProviderRateLimits | RateLimitWindow, string>()

// Transport starts and reset confirmations can share a clock tick. Never persist their order.
let sequence = 0
export function startCodexObservation() {
  return { startedAt: Date.now(), order: ++sequence }
}
export type CodexObservation = ReturnType<typeof startCodexObservation>

type Denial = {
  minutes: number
  at: number
  order: number
  resetsAt?: number
  conditional?: boolean
}

// Only raw responses for the general pool contribute. Display merges cannot manufacture refusals.
export const codexDenials = new WeakMap<ProviderRateLimits, Denial[]>()

export function recordCodexDenials(
  reading: ProviderRateLimits,
  raw: CodexRateLimitWindowsSnapshot,
  refused: boolean,
  { order }: CodexObservation,
  other?: CodexRateLimitWindowsSnapshot
): ProviderRateLimits {
  const at = reading.updatedAt
  const full: Denial[] = []
  for (const w of [raw.primary, raw.secondary, other?.primary, other?.secondary]) {
    const kind = w?.usedPercent === 100 && classifyWindowDuration(w)
    if (w && kind) {
      const minutes =
        kind === 'session' ? CODEX_SESSION_WINDOW_MINUTES : CODEX_WEEKLY_WINDOW_MINUTES
      const reset = typeof w.resetsAt === 'number' ? w.resetsAt * 1000 : 0
      full.push({
        minutes,
        at,
        order,
        resetsAt: reset > at && reset <= at + minutes * 60_000 ? reset : undefined
      })
    }
  }
  if (full.length) {
    codexDenials.set(reading, full)
  } else if (refused) {
    codexDenials.set(
      reading,
      [CODEX_SESSION_WINDOW_MINUTES, CODEX_WEEKLY_WINDOW_MINUTES].map((minutes) => ({
        minutes,
        at,
        order,
        conditional: true
      }))
    )
  }
  return reading
}

export function carryCodexDenials(result: ProviderRateLimits, ...sources: ProviderRateLimits[]) {
  const facts = sources.flatMap((source) => codexDenials.get(source) ?? [])
  if (facts.length) {
    codexDenials.set(result, facts)
  }
  return result
}

type CodexProbe = Pick<ProviderRateLimits, 'session' | 'weekly'> &
  CodexObservation & {
    login?: string
    retryAt?: () => number
  }

// The service copies readings but keeps their windows. Disk, IPC and display fallbacks carry no proof.
const probes = new WeakMap<RateLimitWindow, CodexProbe>()

export function recordCodexWindowProbe(
  raw: CodexRateLimitWindowsSnapshot | null | undefined,
  session: RateLimitWindow | null,
  weekly: RateLimitWindow | null,
  observation: CodexObservation
): void {
  if (!raw || raw.individualLimit != null) {
    return
  }
  const windows = [raw.primary, raw.secondary].filter((w) => w != null)
  if (
    windows.length !== Number(!!session) + Number(!!weekly) ||
    windows.some(
      (w) =>
        (w.windowDurationMins !== CODEX_SESSION_WINDOW_MINUTES &&
          w.windowDurationMins !== CODEX_WEEKLY_WINDOW_MINUTES) ||
        typeof w.usedPercent !== 'number' ||
        !(w.usedPercent >= 0 && w.usedPercent <= 100) ||
        !(
          w.resetsAt === null ||
          (typeof w.resetsAt === 'number' &&
            Number.isSafeInteger(w.resetsAt) &&
            w.resetsAt > 0 &&
            Number.isFinite(new Date(w.resetsAt * 1000).getTime()))
        )
    )
  ) {
    return
  }
  const probe = { session, weekly, ...observation }
  for (const w of [session, weekly]) {
    if (w) {
      probes.set(w, probe)
    }
  }
}

export function codexWindowProbe(reading: ProviderRateLimits): CodexProbe | undefined {
  const key = reading.session ?? reading.weekly
  const probe = key && probes.get(key)
  return probe && probe.session === reading.session && probe.weekly === reading.weekly
    ? probe
    : undefined
}

export function discardCodexProbe(reading: ProviderRateLimits): void {
  if (reading.session) {
    probes.delete(reading.session)
  }
  if (reading.weekly) {
    probes.delete(reading.weekly)
  }
}

export function mapCodexRateLimitWindow(
  raw: CodexRateWindowSnapshot | null | undefined,
  expectedWindowMinutes: number
): RateLimitWindow | null {
  if (!raw || typeof raw.usedPercent !== 'number' || !Number.isFinite(raw.usedPercent)) {
    return null
  }
  let resetDescription: string | null = null
  let resetsAt: number | null = null

  if (typeof raw.resetsAt === 'number' && Number.isFinite(raw.resetsAt) && raw.resetsAt > 0) {
    // Codex reset epochs use seconds.
    const date = new Date(raw.resetsAt * 1000)
    if (!Number.isNaN(date.getTime())) {
      resetsAt = date.getTime()
      resetDescription = formatUsageLimitResetClock(resetsAt, Date.now(), undefined, {
        short: true
      })
    }
  }

  return {
    usedPercent: Math.min(100, Math.max(0, raw.usedPercent)),
    // Normalize the one-minute duration drift in older app-server builds.
    windowMinutes: expectedWindowMinutes,
    resetsAt,
    resetDescription
  }
}

export function mapCodexIndividualLimitWindow(
  raw: CodexRateLimitWindowsSnapshot['individualLimit']
): RateLimitWindow | null {
  if (typeof raw?.remainingPercent !== 'number' || !Number.isFinite(raw.remainingPercent)) {
    return null
  }
  return mapCodexRateLimitWindow(
    { usedPercent: 100 - raw.remainingPercent, resetsAt: raw.resetsAt },
    CODEX_MONTHLY_WINDOW_MINUTES
  )
}
