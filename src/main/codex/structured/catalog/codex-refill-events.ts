import type { AgentSessionUsageLimit } from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import { DEFAULT_POLL_MS, MIN_REFETCH_MS } from '../../../rate-limits/service/service-types'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  codexDenials,
  codexWindowProbe,
  codexReadingOwners,
  startCodexObservation
} from '../../../rate-limits/providers/codex/codex-rate-limit-window-mapper'

type Rejection = {
  at: number
  order?: number
  resetsAt?: number
  clearedAt?: number
  epoch?: number
  conditional?: boolean
}
const refusals = new Map<string, Map<number, Rejection>>()
type Confirmation = {
  at: number
  order: number
  observed: number
  cleared: Map<number, number | false>
}
const confirmations = new Map<string, Confirmation>()
const confirmationLifetime = DEFAULT_POLL_MS + MIN_REFETCH_MS
let nextCleanup = 0

function remember(key: string, minutes: number, next: Rejection): void {
  const windows = refusals.get(key) ?? new Map<number, Rejection>()
  const previous = windows.get(minutes)
  if (
    previous &&
    ((previous.order && next.order && previous.order > next.order) ||
      previous.at > next.at ||
      (previous.at === next.at && !next.order && (previous.resetsAt ?? 0) >= (next.resetsAt ?? 0)))
  ) {
    return
  }
  if (previous && !previous.conditional && !previous.clearedAt) {
    next.conditional = false
  }
  next.epoch ??= previous?.epoch
  windows.set(minutes, next)
  refusals.set(key, windows)
}

// All chats on the same subscription see the rejection before a subsequent admission, including
// while its journal row is being saved. The normal budgeted sweep also restores saved refusals.
export function noteCodexRefusal(limit: AgentSessionUsageLimit, at?: number, epoch?: number): void {
  if (!at) {
    return
  }
  for (const b of limit.blockers ?? []) {
    if (b.provider !== 'codex' || b.scope !== 'window' || !b.reported) {
      continue
    }
    remember(b.reported.binding, b.minutes, { at, resetsAt: b.resetsAt, epoch })
  }
}

export function codexRefusals(
  binding: string,
  now: number
): ReadonlyMap<number, Rejection> | undefined {
  const all = now >= nextCleanup
  if (all) {
    nextCleanup = now + DEFAULT_POLL_MS
  }
  const current = refusals.get(binding)
  const candidates = all ? refusals : current ? [[binding, current] as const] : []
  for (const [key, windows] of candidates) {
    for (const [minutes, rejection] of windows) {
      if ((rejection.resetsAt ?? rejection.at + minutes * 60_000) <= now) {
        windows.delete(minutes)
      }
    }
    if (!windows.size) {
      refusals.delete(key)
    }
  }
  return current
}

export function codexReadingDenials(login: string, now: number) {
  return codexRefusals(`reading:${login}`, now)
}

export function restoreCodexDenial(login: string, minutes: number, denial: Rejection): void {
  remember(`reading:${login}`, minutes, denial)
}

export function noteCodexReset(login: string, at: number): void {
  for (const [key, confirmation] of confirmations) {
    if (at - confirmation.at > confirmationLifetime) {
      confirmations.delete(key)
    }
  }
  if ((confirmations.get(login)?.at ?? 0) <= at) {
    const { order } = startCodexObservation()
    confirmations.set(login, { at, order, observed: order, cleared: new Map() })
  }
}

export function confirmedCodexReset(login: string, now: number): Confirmation | undefined {
  const confirmation = confirmations.get(login)
  return confirmation && now - confirmation.at <= confirmationLifetime ? confirmation : undefined
}

// Keep service denials even when no chat saw the intervening reading. Only an already
// cleared window can spend its confirmation, as the two windows may reset separately.
export function observeCodexReading(reading: ProviderRateLimits, allowRecovery = true): void {
  const login = codexReadingOwners.get(reading)
  if (!login) {
    return
  }
  const now = Date.now()
  codexReadingDenials(login, now)
  const reset = confirmedCodexReset(login, now)
  for (const { minutes, ...denial } of codexDenials.get(reading) ?? []) {
    if (reset && denial.order < (reset.cleared.get(minutes) || reset.order)) {
      continue
    }
    restoreCodexDenial(login, minutes, denial)
    if (reset) {
      reset.observed = Math.max(reset.observed, denial.order)
      if (reset.cleared.has(minutes)) {
        reset.cleared.set(minutes, false)
      }
    }
  }

  // A verified zero corroborates the reset, but only a published current reading can resume a chat.
  const probe = codexWindowProbe(reading)
  if (
    !reset ||
    !allowRecovery ||
    !probe ||
    probe.login !== login ||
    probe.order < reset.observed ||
    probe.startedAt < reset.at ||
    probe.startedAt > reading.updatedAt ||
    reading.updatedAt > now ||
    now - probe.startedAt > MIN_REFETCH_MS ||
    reading.status !== 'ok' ||
    reading.error ||
    reading.usageMetadata?.failureKind
  ) {
    return
  }
  reset.observed = probe.order
  for (const w of [reading.session, reading.weekly]) {
    if (
      w?.usedPercent === 0 &&
      (w.resetsAt === null || w.resetsAt > now) &&
      !reset.cleared.has(w.windowMinutes)
    ) {
      reset.cleared.set(w.windowMinutes, probe.order)
    }
  }
}
