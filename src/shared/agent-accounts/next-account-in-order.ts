import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import {
  overageCarriesTurns,
  rateLimitShowsRoom,
  spentLimitWindowsUntil
} from '../agent-usage/rate-limits/rate-limit-spent-windows'
import type { AutomaticAccountSwitchProvider as P } from '../settings/host-owned-settings'
import {
  hostCooldownPayer,
  matchCooldownUntil,
  type CooldownBucket,
  type CooldownMap,
  type CooldownPayer,
  type ProviderCooldownIndex
} from './account-cooldown-codec'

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
  return spentLimitWindowsUntil(
    [reading.session, reading.weekly, reading.monthly, modelWindow && reading[modelWindow]],
    Number.POSITIVE_INFINITY,
    now
  )
}

const FABLE_RE = /^(?:(?:[a-z]+\.)?anthropic[/.])?(?:claude-)?fable(?=$|[-\s\d[])/i
const GEM_RE = /^(?:google\/)?(?:gemini|gemma)-|^tab_/i
const TP_RE = /^(?:anthropic\/|openai\/)?(?:claude-|gpt-|o[134](?:-|$))/i
type Payers = readonly (CooldownPayer | undefined)[]
type CD = CooldownMap | ProviderCooldownIndex | undefined
type CM = CooldownMap | undefined
type Reading = ProviderRateLimits | null | undefined
type Scope = 'fable' | 'ordinary' | 'gemini' | '3p' | 'all' | 'unknown'
export type AccountQuotaDemand = { provider: P; scope: Scope; integration?: string }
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
  let scope: Demand['scope'] = g === 'unknown' ? 'unknown' : 'all'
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
export const combineAccountQuotaDemands = (p: P, ds: readonly Demand[]): Demand => {
  const same = ds.every((d) => d.scope === ds[0].scope && d.integration === ds[0].integration)
  const unk = p === 'antigravity' || ds.some((d) => d.scope === 'unknown')
  const fb: Demand = { provider: p, scope: unk ? 'unknown' : 'all' }
  return !ds.length ? deriveAccountQuotaDemand({ provider: p }) : same ? ds[0] : fb
}
export const bucketAppliesToDemand = (p: P, b: CooldownBucket, d: Demand) => {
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
  const act = ps.filter((x): x is CooldownPayer => x !== undefined)
  const ok = (b: CooldownBucket) => bucketAppliesToDemand(p, b, d)
  const u = cd && act.length ? matchCooldownUntil(p, act, cd, now, ok) : 0
  return u > now ? u : undefined
}
export const isHostAccountCoolingDown = (p: P, id: Id, cd: CM, now: number, m?: string) => {
  const d = deriveAccountQuotaDemand({ provider: p, model: m })
  return payerCooldownUntil(p, [hostCooldownPayer(p, id)], d, cd, now) !== undefined
}
const agyHit = (b: { id?: string; group?: string }, s: Demand['scope']) =>
  s === 'all' ||
  s === 'unknown' ||
  (b.id
    ? b.id.startsWith(`${s}-`)
    : Boolean(b.group) && /^gemini\b/i.test(b.group ?? '') === (s === 'gemini'))
const demandWins = (r: ProviderRateLimits, d?: Demand) => {
  const fw = d?.provider === 'claude' && d.scope !== 'ordinary' ? r.fableWeekly : null
  return d?.provider === 'antigravity'
    ? (r.buckets ?? []).filter((b) => agyHit(b, d.scope))
    : [r.session, r.weekly, r.monthly, fw]
}
const hasRoom = (r: ProviderRateLimits, d?: Demand) =>
  d?.provider === 'antigravity'
    ? demandWins(r, d).some((b) => b != null && b.usedPercent < 100)
    : rateLimitShowsRoom(r) ||
      (d?.provider === 'claude' && d.scope === 'fable' && (r.fableWeekly?.usedPercent ?? 100) < 100)
export const demandReadingSpentUntil = (r: Reading, d?: Demand, at = Infinity) =>
  !r || r.status !== 'ok' || overageCarriesTurns(r.extraUsage)
    ? undefined
    : spentLimitWindowsUntil(demandWins(r, d), at)
const spentOf = demandReadingSpentUntil
export const demandReadingShowsRoom = (r?: Reading, d?: Demand) =>
  Boolean(
    r?.status === 'ok' && d?.scope !== 'unknown' && spentOf(r, d) === undefined && hasRoom(r, d)
  )
const fin = (n: number | null | undefined): n is number =>
  typeof n === 'number' && Number.isFinite(n)
export function evaluatePayerDemand(d: Demand, r: Reading, now: number, o: Opts): Verdict {
  const p = d.provider
  const cdU = o.payers ? payerCooldownUntil(p, o.payers, d, o.cd, now) : undefined
  const ok = r?.status === 'ok' && (p !== 'antigravity' || r.error === null) ? r : null
  const fresh = ok && now - ok.updatedAt <= o.staleMs ? ok : null
  const sameGen = !o.auth || !ok || ok.updatedAt >= o.auth.lastAuthenticatedAt
  const act = fresh ?? (o.retainStale !== false && ok && sameGen ? ok : null)
  const over = Boolean(
    (o.allowOverage && act && overageCarriesTurns(act.extraUsage)) ||
    (p === 'antigravity' && act?.extraUsage?.enabled)
  )
  let [unk, rK] = [false, 0]
  for (const w of act && !over ? demandWins(act, d) : []) {
    if (w && w.usedPercent >= 100) {
      unk ||= Boolean(fresh) && !fin(w.resetsAt)
      rK = fin(w.resetsAt) && w.resetsAt > now ? Math.max(rK, w.resetsAt) : rK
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
export const earliestViablePayerResetAt = (vs: readonly PayerDemandVerdict[], now: number) => {
  const ok = vs.length > 0 && vs.every((v) => v.status === 'spent')
  const t = ok ? vs.flatMap((v) => (fin(v.freesAt) && v.freesAt > now ? [v.freesAt] : [])) : []
  return t.length ? Math.min(...t) : undefined
}
