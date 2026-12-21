import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  usageLimitRetryAt,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import {
  sameAccountHome,
  type usageLimitCutLaunch
} from './structured-agent-session-usage-limit-relaunch'
import { isSameUsageSlot } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NativeChatUsageLimitCut } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  confirmedCodexReset,
  codexReadingDenials,
  codexRefusals
} from '../../../codex/structured/catalog/codex-refill-events'
import {
  codexReadingOwners,
  codexWindowProbe
} from '../../../rate-limits/providers/codex/codex-rate-limit-window-mapper'
import {
  CODEX_SESSION_WINDOW_MINUTES,
  CODEX_WEEKLY_WINDOW_MINUTES
} from '../../../rate-limits/providers/codex/codex-rate-limit-window-classification'
import { MIN_REFETCH_MS } from '../../../rate-limits/service/service-types'
import type { UsageLimitAccountScope } from './structured-agent-session-usage-limit-account-types'

export function codexRefillScope(
  scope: UsageLimitAccountScope | undefined,
  current: () => AgentSessionRecord | null | undefined,
  hit: ReturnType<typeof usageLimitCutLaunch>,
  cut: Omit<HostUsageLimitCut, 'chain'>
): UsageLimitAccountScope | undefined {
  if (!scope?.codexRefill) {
    return scope
  }
  const source = scope.codexRefill
  const home = hit.home
  if (
    hit.route !== 'managed' ||
    !home ||
    hit.accountId !== source.accountId ||
    cut.signedOut ||
    cut.switchOnly ||
    !cut.turnEndedAt ||
    !(source.lastAuthenticatedAt < cut.turnEndedAt)
  ) {
    return { ...scope, codexRefill: undefined }
  }
  const enabled = () => {
    const record = current()
    const launch = record?.launchedAccount
    return (
      source.enabled() &&
      record?.provider === 'codex' &&
      record.location.wslDistro === null &&
      !!record.options?.model &&
      cut.blockers?.every(
        (b) =>
          b.provider === 'codex' &&
          b.scope === 'window' &&
          b.reported?.model === record.options?.model
      ) === true &&
      (!launch ||
        (launch.route === 'managed' &&
          launch.accountId === source.accountId &&
          sameAccountHome(home, launch.accountHome)))
    )
  }
  return { ...scope, codexRefill: { ...source, enabled } }
}

export function checkCodexRefill(
  cut: NativeChatUsageLimitCut & Pick<HostUsageLimitCut, 'refillRetry'>,
  source: NonNullable<UsageLimitAccountScope['codexRefill']>,
  hold: { refill?: ProviderRateLimits },
  reading: ProviderRateLimits | null | undefined,
  now: number
): 'recovered' | 'waiting' | undefined {
  const ended = cut.turnEndedAt
  if (!ended || !cut.blockers?.length || !source.enabled()) {
    return
  }
  const rejected = new Map<number, number>()
  for (const b of cut.blockers) {
    if (
      b.provider !== 'codex' ||
      b.scope !== 'window' ||
      b.reported?.binding !== source.binding ||
      b.reported.inexact ||
      (b.minutes !== CODEX_SESSION_WINDOW_MINUTES && b.minutes !== CODEX_WEEKLY_WINDOW_MINUTES) ||
      !b.resetsAt ||
      b.resetsAt <= ended ||
      b.resetsAt > ended + b.minutes * 60_000
    ) {
      return
    }
    if (b.resetsAt > now) {
      rejected.set(b.minutes, b.resetsAt)
    }
  }
  if (!rejected.size) {
    return
  }
  // A local refusal spends an early attempt, not the provider's new period or the original timer.
  if ((cut.refillRetry?.count ?? 0) >= 5 || now < usageLimitRetryAt(cut.refillRetry)) {
    return
  }
  const meta = reading?.usageMetadata
  const slot = meta?.readingAccount
  if (
    !reading ||
    reading.provider !== 'codex' ||
    !slot ||
    slot.accountId !== source.accountId ||
    slot.runtime !== 'host' ||
    slot.wslDistro !== null ||
    !isSameUsageSlot(slot, meta?.attemptedAccount) ||
    !(reading.updatedAt > ended && reading.updatedAt <= now)
  ) {
    return 'waiting'
  }
  const probe = codexWindowProbe(reading)
  const owner = codexReadingOwners.get(reading.session ?? reading.weekly ?? reading)
  if (owner && owner !== source.login) {
    return 'waiting'
  }
  const last = hold.refill
  if (
    last &&
    last !== reading &&
    (reading.updatedAt <= last.updatedAt || (probe && probe.startedAt < last.updatedAt))
  ) {
    return 'waiting'
  }
  if (reading.status !== 'fetching') {
    hold.refill = reading
  }
  if (
    reading.status !== 'ok' ||
    reading.error !== null ||
    meta?.failureKind ||
    meta?.unsupportedUsage ||
    meta?.unverifiableOwner ||
    meta?.authFailureAccount ||
    meta?.apiKeyBilling ||
    (meta?.retryAtMs ?? 0) > now ||
    reading.monthly ||
    reading.fableWeekly ||
    reading.buckets?.length
  ) {
    return 'waiting'
  }
  const windows = [reading.session, reading.weekly].filter((w) => w != null)
  if (
    meta?.source === 'live-session' ||
    !probe ||
    probe.login !== source.login ||
    (probe.retryAt?.() ?? 0) > now ||
    probe.startedAt <= Math.max(ended, cut.refillRetry?.at ?? 0) ||
    probe.startedAt > reading.updatedAt ||
    now - probe.startedAt > MIN_REFETCH_MS
  ) {
    return 'waiting'
  }
  // A lower percentage can lag a rejection. Require a new period already underway at
  // request start, or a confirmed redemption followed by an empty window.
  const refusals = codexRefusals(source.binding, now)
  const service = codexReadingDenials(source.login, now)
  const reset = confirmedCodexReset(source.login, now)
  if (reset && (probe.startedAt < reset.at || probe.order < reset.observed)) {
    return 'waiting'
  }
  let ready = windows.every((w) => w.usedPercent < 100)
  for (const minutes of new Set([
    ...rejected.keys(),
    ...(service?.keys() ?? []),
    ...(refusals?.keys() ?? [])
  ])) {
    const refusal = refusals?.get(minutes)
    if (rejected.has(minutes) && source.epoch > (refusal?.epoch ?? 0)) {
      return 'waiting'
    }
    const negative = service?.get(minutes)
    const cleared = Math.max(negative?.clearedAt ?? 0, refusal?.clearedAt ?? 0)
    const deniedAt = Math.max(negative?.at ?? 0, refusal?.at ?? 0)
    if (
      !rejected.has(minutes) &&
      ((!refusal && negative?.conditional) || (cleared >= deniedAt && probe.startedAt >= cleared))
    ) {
      continue
    }
    const w = windows.find((candidate) => candidate.windowMinutes === minutes)
    const denied = Math.max(rejected.has(minutes) ? ended : 0, refusal?.at ?? 0)
    const start = w?.resetsAt && w.resetsAt - minutes * 60_000
    const newPeriod =
      !!start &&
      start > Math.max(negative?.at ?? 0, denied) &&
      start <= probe.startedAt &&
      (w?.resetsAt ?? 0) > Math.max(rejected.get(minutes) ?? 0, refusal?.resetsAt ?? 0)
    const redeemed = reset && reset.at > denied && reset.cleared.get(minutes)
    if (
      !w ||
      w.usedPercent >= 100 ||
      (w.resetsAt !== null && w.resetsAt <= now) ||
      (!newPeriod && !redeemed)
    ) {
      ready = false
      continue
    }
    // Remember an independently resolved sibling window even if another one still blocks.
    if (refusal) {
      refusal.clearedAt ??= reading.updatedAt
    }
    if (negative) {
      negative.clearedAt ??= reading.updatedAt
    }
  }
  return ready ? 'recovered' : 'waiting'
}
