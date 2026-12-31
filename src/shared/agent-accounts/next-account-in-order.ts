import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../agent-usage/rate-limits/rate-limit-types'
import * as rlW from '../agent-usage/rate-limits/rate-limit-spent-windows'
import { withoutResetWindows } from '../agent-usage/rate-limits/without-reset-windows'
import type { AutomaticAccountSwitchProvider as P } from '../settings/host-owned-settings'
import type { AccountSoftUsageCap } from '../settings/soft-usage-caps'
import * as cc from './account-cooldown-codec'
import { isFiniteNumber } from '../validation/finite-number'

/** Candidates after `currentId` in saved order, wrapping around to earlier accounts. */
export function accountsAfterInOrder<T extends { id: string }>(
  ordered: readonly T[],
  currentId: string | null | undefined
): T[] {
  const index = currentId ? ordered.findIndex((account) => account.id === currentId) : -1
  if (index < 0) {
    return ordered.filter((account) => account.id !== currentId)
  }
  return [...ordered.slice(index + 1), ...ordered.slice(0, index)]
}

/** Undefined is unknown or room, null is known spent with no reset. Paid overage adds no room. */
export function subscriptionSpentUntil(
  reading: ProviderRateLimits | null,
  modelWindow: 'fableWeekly' | undefined,
  now: number
): number | null | undefined {
  if (reading?.status !== 'ok') {
    return undefined
  }
  return rlW.spentLimitWindowsUntil(
    [reading.session, reading.weekly, reading.monthly, modelWindow && reading[modelWindow]],
    Number.POSITIVE_INFINITY,
    now
  )
}

const FABLE_RE = /^(?:(?:[a-z]+\.)?anthropic[/.])?(?:claude-)?fable(?=$|[-\s\d[])/i
const GEM_RE = /^(?:google\/)?(?:gemini|gemma)-|^tab_/i
const TP_RE = /^(?:anthropic\/|openai\/)?(?:claude-|gpt-|o[134](?:-|$))/i
type Payers = readonly (cc.CooldownPayer | undefined)[]
type CD = cc.CooldownMap | cc.ProviderCooldownIndex | undefined
type CM = cc.CooldownMap | undefined
type Reading = ProviderRateLimits | null | undefined
type Scope = 'fable' | 'ordinary' | 'gemini' | '3p' | 'all' | 'unknown'
export type AccountQuotaDemand = { provider: P; scope: Scope; integration?: string }
export type PayerDemandVerdict = {
  status: 'room' | 'unknown' | 'spent'
  /** True when spent solely because a configured per-account soft usage cap was reached. */
  softCapped?: true
  freesAt?: number | null
  knownResetAt?: number
  freshUntil?: number
}
export type EvaluatePayerDemandOpts = {
  payers?: Payers
  cd?: CD
  auth?: { lastAuthenticatedAt: number }
  staleMs: number
  allowOverage?: boolean
  retainStale?: boolean
  softCap?: AccountSoftUsageCap
  suppressedSoftCapWindows?: ReadonlySet<string>
}
type Demand = AccountQuotaDemand
type Opts = EvaluatePayerDemandOpts
type Verdict = PayerDemandVerdict
type Id = string | null
type DemandIn = { provider: P; model?: string; group?: string; integration?: string }
export const isFableModel = (m: string | undefined) => FABLE_RE.test(m?.trim() ?? '')
export function deriveAccountQuotaDemand(i: DemandIn): Demand {
  const [p, ig, m, g] = [i.provider, i.integration?.trim(), i.model?.trim(), i.group?.trim()]
  let scope: Scope = g === 'unknown' ? 'unknown' : 'all'
  if (p === 'claude') {
    const f = g === 'fable' || isFableModel(m || g)
    scope = g === 'unknown' || g === 'all' ? g : f ? 'fable' : 'ordinary'
  } else if (p === 'antigravity') {
    const gem = !g && (ig === 'google' || Boolean(m && GEM_RE.test(m)))
    const tp = !g && (ig === 'anthropic' || ig === 'openai' || Boolean(m && TP_RE.test(m)))
    scope = g === 'gemini' || g === '3p' ? g : gem ? 'gemini' : tp ? '3p' : 'unknown'
  }
  return { provider: p, scope, ...(ig ? { integration: ig } : {}) }
}
const dOf = deriveAccountQuotaDemand
export const combineAccountQuotaDemands = (p: P, ds: readonly Demand[]): Demand => {
  const same = ds.every((d) => d.scope === ds[0].scope && d.integration === ds[0].integration)
  const scope = p === 'antigravity' || ds.some((d) => d.scope === 'unknown') ? 'unknown' : 'all'
  return !ds.length ? dOf({ provider: p }) : same ? ds[0] : { provider: p, scope }
}
export const bucketAppliesToDemand = (p: P, b: cc.CooldownBucket, d: Demand) => {
  if (b === 'all') {
    return true
  }
  if (p === 'claude') {
    const fw = b !== 'c.fableWeekly' || d.scope !== 'ordinary'
    return fw && (b !== 'c.ordinaryWeekly' || d.scope !== 'fable')
  }
  const g =
    p === 'antigravity' ? (/^a\.(?:id\.)?(all|gemini|3p)(?:\.|$)/.exec(b)?.[1] ?? 'all') : 'all'
  return g === 'all' || d.scope === 'all' || d.scope === 'unknown' || g === d.scope
}
export const payerCooldownUntil = (p: P, ps: Payers, d: Demand, cd: CD, now: number) => {
  const act = ps.filter((x): x is cc.CooldownPayer => x !== undefined)
  const ok = (b: cc.CooldownBucket) => bucketAppliesToDemand(p, b, d)
  const u = cd && act.length ? cc.matchCooldownUntil(p, act, cd, now, ok) : 0
  return u > now ? u : undefined
}
export const isHostAccountCoolingDown = (p: P, id: Id, cd: CM, now: number, m?: string) =>
  payerCooldownUntil(p, [cc.hostCooldownPayer(p, id)], dOf({ provider: p, model: m }), cd, now) !==
  undefined
const agyHit = ({ id, group: g }: { id?: string; group?: string }, s: Scope) =>
  s === 'all' ||
  s === 'unknown' ||
  (id ? id.startsWith(`${s}-`) : Boolean(g) && /^gemini\b/i.test(g!) === (s === 'gemini'))
const demandWins = (r: ProviderRateLimits, d?: Demand) => {
  const fw = d?.provider === 'claude' && d.scope !== 'ordinary' ? r.fableWeekly : null
  return d?.provider === 'antigravity'
    ? (r.buckets ?? []).filter((b) => agyHit(b, d.scope))
    : [r.session, r.weekly, r.monthly, fw]
}
// Preserve windowless replies, but don't let expiry alone turn a reading into a release.
export const hasOnlyElapsedDemandWindows = (
  raw: ProviderRateLimits,
  current: ProviderRateLimits,
  d?: Demand
) =>
  raw !== current &&
  !rlW.overageCarriesTurns(raw.extraUsage) &&
  !demandWins(current, d).some(Boolean) &&
  demandWins(raw, d).some(Boolean)
export function windowSoftCapThreshold(
  r: ProviderRateLimits,
  w: RateLimitWindow,
  cap: AccountSoftUsageCap | undefined
): number {
  if (!cap) {
    return 100
  }
  if (w === r.session) {
    return cap.sessionPercent ?? 100
  }
  if (w === r.weekly || w === r.fableWeekly) {
    return cap.weeklyPercent ?? 100
  }
  if (r.provider === 'antigravity') {
    if (w.windowMinutes > 0 && w.windowMinutes <= 360) {
      return cap.sessionPercent ?? 100
    }
    if (w.windowMinutes >= 1440) {
      return cap.weeklyPercent ?? 100
    }
  }
  return 100
}
const hasAnySoftCap = (cap: AccountSoftUsageCap | undefined): boolean =>
  cap !== undefined && (cap.sessionPercent !== undefined || cap.weeklyPercent !== undefined)
export function softCapWindowKey(r: ProviderRateLimits, w: RateLimitWindow): string {
  if (w === r.session) {
    return 'session'
  }
  if (w === r.weekly) {
    return 'weekly'
  }
  if (w === r.fableWeekly) {
    return 'fableWeekly'
  }
  if (r.provider === 'antigravity') {
    const bucket = r.buckets?.find((entry) => entry === w)
    if (bucket) {
      return `bucket:${bucket.id ?? `${bucket.group ?? ''}:${bucket.name}:${bucket.windowMinutes}`}`
    }
  }
  return `window:${w.windowMinutes}`
}
const defaultSoftCapDemand = (provider: ProviderRateLimits['provider']): Demand =>
  provider === 'antigravity'
    ? { provider: 'antigravity', scope: 'all' }
    : provider === 'claude'
      ? { provider: 'claude', scope: 'ordinary' }
      : { provider: 'codex', scope: 'all' }
export const softCapDemandWindows = (r: ProviderRateLimits, d?: Demand): RateLimitWindow[] =>
  demandWins(r, d ?? defaultSoftCapDemand(r.provider)).filter(
    (w): w is RateLimitWindow => w != null
  )
const effectiveWindowSoftCapThreshold = (
  r: ProviderRateLimits,
  w: RateLimitWindow,
  cap: AccountSoftUsageCap | undefined,
  suppressed?: ReadonlySet<string>
): number => (suppressed?.has(softCapWindowKey(r, w)) ? 100 : windowSoftCapThreshold(r, w, cap))

export function hasCrossedSoftUsageCap(
  r: Reading,
  cap: AccountSoftUsageCap | undefined,
  now: number,
  o?: {
    staleMs?: number
    auth?: { lastAuthenticatedAt: number }
    retainStale?: boolean
    demand?: Demand
    suppressedSoftCapWindows?: ReadonlySet<string>
  }
): boolean {
  if (!hasAnySoftCap(cap) || r?.status !== 'ok') {
    return false
  }
  if (r.provider === 'antigravity' && r.error !== null) {
    return false
  }
  const ok = withoutResetWindows(r, now)
  const staleMs = o?.staleMs ?? Number.POSITIVE_INFINITY
  const fresh = now - ok.updatedAt <= staleMs
  const sameGen = !o?.auth || ok.updatedAt >= o.auth.lastAuthenticatedAt
  if (!fresh && (o?.retainStale === false || !sameGen)) {
    return false
  }
  // Use the same window scope as candidate selection so a trigger cannot pick an equally capped account.
  const windows = softCapDemandWindows(ok, o?.demand)
  return windows.some((w) => {
    const threshold = effectiveWindowSoftCapThreshold(ok, w, cap, o?.suppressedSoftCapWindows)
    if (threshold >= 100 || w.usedPercent < threshold) {
      return false
    }
    return fresh || (isFiniteNumber(w.resetsAt) && w.resetsAt > now)
  })
}
export const isAccountAtSoftUsageCap = (
  r: Reading,
  cap: AccountSoftUsageCap | undefined,
  now = Date.now()
): boolean => hasCrossedSoftUsageCap(r, cap, now)
const hasRoom = (
  r: ProviderRateLimits,
  d?: Demand,
  cap?: AccountSoftUsageCap,
  suppressed?: ReadonlySet<string>
) => {
  if (d?.provider === 'antigravity') {
    return demandWins(r, d).some(
      (b) => b != null && b.usedPercent < effectiveWindowSoftCapThreshold(r, b, cap, suppressed)
    )
  }
  if (hasAnySoftCap(cap)) {
    const wins = demandWins(r, d).filter((w): w is RateLimitWindow => w != null)
    return (
      wins.length > 0 &&
      wins.every((w) => w.usedPercent < effectiveWindowSoftCapThreshold(r, w, cap, suppressed))
    )
  }
  return (
    rlW.rateLimitShowsRoom(r) ||
    (d?.provider === 'claude' && d.scope === 'fable' && (r.fableWeekly?.usedPercent ?? 100) < 100)
  )
}
export const demandReadingSpentUntil = (r: Reading, d?: Demand, at = Infinity) =>
  !r || r.status !== 'ok' || rlW.overageCarriesTurns(r.extraUsage)
    ? undefined
    : rlW.spentLimitWindowsUntil(demandWins(r, d), at)
const sOf = demandReadingSpentUntil
export const demandReadingShowsRoom = (r: Reading, d: Demand | undefined, now: number) => {
  const cur = r && withoutResetWindows(r, now)
  return Boolean(
    cur?.status === 'ok' && d?.scope !== 'unknown' && sOf(cur, d) === undefined && hasRoom(cur, d)
  )
}
function evalDemandWindows(
  act: ProviderRateLimits | null,
  d: Demand,
  now: number,
  fresh: boolean,
  over: boolean,
  softCap: AccountSoftUsageCap | undefined,
  suppressed?: ReadonlySet<string>
) {
  let [unk, rK, hardSpent, softCapped] = [false, 0, false, false]
  for (const w of act ? demandWins(act, d) : []) {
    if (!w) {
      continue
    }
    const hardHit = !over && w.usedPercent >= 100
    const cap = effectiveWindowSoftCapThreshold(act!, w, softCap, suppressed)
    const softHit = cap < 100 && w.usedPercent >= cap
    if (!hardHit && !softHit) {
      continue
    }
    const unknownReset = fresh && !isFiniteNumber(w.resetsAt)
    const futureReset = isFiniteNumber(w.resetsAt) && w.resetsAt > now ? w.resetsAt : 0
    if (!unknownReset && futureReset === 0) {
      continue
    }
    unk ||= unknownReset
    rK = Math.max(rK, futureReset)
    hardSpent ||= hardHit
    softCapped ||= softHit
  }
  return { unk, rK, softOnly: softCapped && !hardSpent }
}
export function evaluatePayerDemand(d: Demand, r: Reading, now: number, o: Opts): Verdict {
  const p = d.provider
  const cdU = o.payers ? payerCooldownUntil(p, o.payers, d, o.cd, now) : undefined
  const ok =
    r?.status === 'ok' && (p !== 'antigravity' || r.error === null)
      ? withoutResetWindows(r, now)
      : null
  const fresh = ok && now - ok.updatedAt <= o.staleMs ? ok : null
  const sameGen = !o.auth || !ok || ok.updatedAt >= o.auth.lastAuthenticatedAt
  const act = fresh ?? (o.retainStale !== false && ok && sameGen ? ok : null)
  const ov = o.allowOverage && act && rlW.overageCarriesTurns(act.extraUsage)
  const over = Boolean(ov || (p === 'antigravity' && act?.extraUsage?.enabled))
  const { unk, rK, softOnly } = evalDemandWindows(
    act,
    d,
    now,
    Boolean(fresh),
    over,
    o.softCap,
    o.suppressedSoftCapWindows
  )
  const known = Math.max(cdU ?? 0, rK) || undefined
  const ret = Math.max(cdU ?? 0, sameGen ? rK : 0) || undefined
  const fU = fresh ? fresh.updatedAt + o.staleMs + 1 : undefined
  if (unk || known !== undefined) {
    const ext = {
      ...(softOnly && cdU === undefined && { softCapped: true as const }),
      ...(ret && { knownResetAt: ret }),
      ...(fU && { freshUntil: fU })
    }
    return { status: 'spent', freesAt: unk ? null : known, ...ext }
  }
  const room = Boolean(
    fresh && d.scope !== 'unknown' && hasRoom(fresh, d, o.softCap, o.suppressedSoftCapWindows)
  )
  return { status: room ? 'room' : 'unknown', ...(room && fU ? { freshUntil: fU } : {}) }
}
export const earliestViablePayerResetAt = (vs: readonly Verdict[], now: number) => {
  const ok = vs.length > 0 && vs.every((v) => v.status === 'spent')
  const t = ok
    ? vs.flatMap((v) => (isFiniteNumber(v.freesAt) && v.freesAt > now ? [v.freesAt] : []))
    : []
  return t.length ? Math.min(...t) : undefined
}
