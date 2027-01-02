import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import * as rlW from '../agent-usage/rate-limits/rate-limit-spent-windows'
import { usageLoginRefusedAt } from '../agent-usage/rate-limits/usage-sign-out'
import { withoutResetWindows } from '../agent-usage/rate-limits/without-reset-windows'
import type { AutomaticAccountSwitchProvider as P } from '../settings/host-owned-settings'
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
export type AccountQuotaDemand = { provider: P; scope: Scope; model?: string; integration?: string }
export type PayerDemandVerdict = {
  status: 'room' | 'unknown' | 'spent'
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
  const model = p === 'antigravity' && m
  return { provider: p, scope, ...(model && { model }), ...(ig ? { integration: ig } : {}) }
}
const dOf = deriveAccountQuotaDemand
export const combineAccountQuotaDemands = (p: P, ds: readonly Demand[]): Demand => {
  const same = ds.every(
    (d) => d.model === ds[0].model && d.scope === ds[0].scope && d.integration === ds[0].integration
  )
  const scope = p === 'antigravity' || ds.some((d) => d.scope === 'unknown') ? 'unknown' : 'all'
  return !ds.length ? dOf({ provider: p }) : same ? ds[0] : { provider: p, scope }
}
export const bucketAppliesToDemand = (p: P, b: cc.CooldownBucket, d: Demand) => {
  if (b.startsWith('a.model.')) {
    return !!d.model && b === cc.modelBucket(d.model)
  }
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
/** `minutes` is the meter the stop's date points to; a group without a 5-hour meter uses its weekly one. */
export function antigravityGroupRecovered(
  raw: ProviderRateLimits,
  current: ProviderRateLimits,
  d: Demand,
  minutes: number,
  maxUsed: number
) {
  const scopes =
    d.scope === 'gemini' || d.scope === '3p' ? ([d.scope] as const) : (['gemini', '3p'] as const)
  return scopes.every((scope) => {
    const has5h = demandWins(raw, { ...d, scope }).some((w) => w?.windowMinutes === 300)
    const windows = demandWins(current, { ...d, scope })
    const stopped = windows.filter((w) => w?.windowMinutes === (has5h ? minutes : 10_080))
    return (
      stopped.length > 0 &&
      stopped.every((w) => w && w.usedPercent <= maxUsed) &&
      windows.every((w) => w && w.usedPercent < 100)
    )
  })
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
const hasRoom = (r: ProviderRateLimits, d?: Demand) =>
  d?.provider === 'antigravity'
    ? demandWins(r, d).some((b) => b != null && b.usedPercent < 100)
    : rlW.rateLimitShowsRoom(r) ||
      (d?.provider === 'claude' && d.scope === 'fable' && (r.fableWeekly?.usedPercent ?? 100) < 100)
export const demandReadingSpentUntil = (r: Reading, d?: Demand, at = Infinity) =>
  !r || r.status !== 'ok' || rlW.overageCarriesTurns(r.extraUsage)
    ? undefined
    : rlW.spentLimitWindowsUntil(demandWins(r, d), at)
const sOf = demandReadingSpentUntil
export const demandReadingShowsRoom = (r: Reading, d: Demand | undefined, now: number) => {
  const cur = r && withoutResetWindows(r, now)
  return Boolean(
    cur?.status === 'ok' &&
    !cur.usageMetadata?.hydrated &&
    d?.scope !== 'unknown' &&
    sOf(cur, d) === undefined &&
    hasRoom(cur, d)
  )
}
function demandReadingForEvaluation(p: P, r: Reading, now: number) {
  if (r?.status === 'ok' && (p !== 'antigravity' || r.error === null)) {
    const ok = withoutResetWindows(r, now)
    return { ok, obs: ok }
  }
  if (
    p === 'claude' &&
    r?.status === 'error' &&
    r.usageMetadata?.readingAccount !== undefined &&
    usageLoginRefusedAt(r, now) === undefined
  ) {
    return { ok: null, obs: withoutResetWindows(r, now) }
  }
  return { ok: null, obs: null }
}
export function evaluatePayerDemand(d: Demand, r: Reading, now: number, o: Opts): Verdict {
  const p = d.provider
  const cdU = o.payers ? payerCooldownUntil(p, o.payers, d, o.cd, now) : undefined
  const { ok, obs } = demandReadingForEvaluation(p, r, now)
  const fresh = ok && !ok.usageMetadata?.hydrated && now - ok.updatedAt <= o.staleMs ? ok : null
  const sameGen = !o.auth || !obs || obs.updatedAt >= o.auth.lastAuthenticatedAt
  const act = fresh ?? (o.retainStale !== false && obs && sameGen ? obs : null)
  const ov =
    o.allowOverage &&
    act &&
    (act.usageMetadata?.hydrated || rlW.overageCarriesTurns(act.extraUsage))
  const over = Boolean(ov || (p === 'antigravity' && act?.extraUsage?.enabled))
  let [unk, rK] = [false, 0]
  for (const w of act && !over ? demandWins(act, d) : []) {
    if (w && w.usedPercent >= 100) {
      unk ||= Boolean(fresh) && !isFiniteNumber(w.resetsAt)
      rK = isFiniteNumber(w.resetsAt) && w.resetsAt > now ? Math.max(rK, w.resetsAt) : rK
    }
  }
  const known = Math.max(cdU ?? 0, rK) || undefined
  const ret = Math.max(cdU ?? 0, sameGen ? rK : 0) || undefined
  const fU = fresh ? fresh.updatedAt + o.staleMs + 1 : undefined
  if (unk || known !== undefined) {
    const ext = { ...(ret && { knownResetAt: ret }), ...(fU && { freshUntil: fU }) }
    return { status: 'spent', freesAt: unk ? null : known, ...ext }
  }
  const room = Boolean(fresh && d.scope !== 'unknown' && hasRoom(fresh, d))
  return { status: room ? 'room' : 'unknown', ...(room && fU ? { freshUntil: fU } : {}) }
}
export const earliestViablePayerResetAt = (vs: readonly Verdict[], now: number) => {
  const ok = vs.length > 0 && vs.every((v) => v.status === 'spent')
  const t = ok
    ? vs.flatMap((v) => (isFiniteNumber(v.freesAt) && v.freesAt > now ? [v.freesAt] : []))
    : []
  return t.length ? Math.min(...t) : undefined
}
