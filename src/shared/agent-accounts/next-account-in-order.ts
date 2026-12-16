import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import {
  overageCarriesTurns,
  rateLimitShowsRoom,
  spentLimitWindowsUntil
} from '../agent-usage/rate-limits/rate-limit-spent-windows'
import type { AutomaticAccountSwitchProvider as Provider } from '../settings/host-owned-settings'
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
type CD = CooldownMap | ProviderCooldownIndex
type Reading = ProviderRateLimits | null | undefined
export type AccountQuotaDemand = {
  provider: Provider
  scope: 'fable' | 'ordinary' | 'gemini' | '3p' | 'all' | 'unknown'
  integration?: string
}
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
export const isFableModel = (m: string | undefined) => FABLE_RE.test(m?.trim() ?? '')
export function deriveAccountQuotaDemand(i: {
  provider: Provider
  model?: string
  group?: string
  integration?: string
}): Demand {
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
export const combineAccountQuotaDemands = (p: Provider, ds: readonly Demand[]): Demand => {
  if (!ds.length) {
    return deriveAccountQuotaDemand({ provider: p })
  }
  if (ds.every((d) => d.scope === ds[0].scope && d.integration === ds[0].integration)) {
    return ds[0]
  }
  const unk = p === 'antigravity' || ds.some((d) => d.scope === 'unknown')
  return { provider: p, scope: unk ? 'unknown' : 'all' }
}
export const bucketAppliesToDemand = (p: Provider, b: CooldownBucket, d: Demand) => {
  if (b === 'all') {
    return true
  }
  if (p === 'claude') {
    return (
      (b !== 'c.fableWeekly' || d.scope !== 'ordinary') &&
      (b !== 'c.ordinaryWeekly' || d.scope !== 'fable')
    )
  }
  const g =
    p === 'antigravity' ? (/^a\.(?:id\.)?(all|gemini|3p)(?:\.|$)/.exec(b)?.[1] ?? 'all') : 'all'
  return g === 'all' || d.scope === 'all' || d.scope === 'unknown' || g === d.scope
}
export const payerCooldownUntil = (
  p: Provider,
  ps: Payers,
  d: Demand,
  cd: CD | undefined,
  now: number
) => {
  const act = ps.filter((x): x is CooldownPayer => x !== undefined)
  const u =
    cd && act.length
      ? matchCooldownUntil(p, act, cd, now, (b) => bucketAppliesToDemand(p, b, d))
      : 0
  return u > now ? u : undefined
}
export const isHostAccountCoolingDown = (
  p: Provider,
  id: string | null,
  cd: CooldownMap | undefined,
  now: number,
  model?: string
) => {
  const d = deriveAccountQuotaDemand({ provider: p, model })
  return payerCooldownUntil(p, [hostCooldownPayer(p, id)], d, cd, now) !== undefined
}
const demandWins = (r: ProviderRateLimits, d?: Demand) => {
  if (d?.provider !== 'antigravity') {
    return [
      r.session,
      r.weekly,
      r.monthly,
      d?.provider === 'claude' && d.scope !== 'ordinary' ? r.fableWeekly : null
    ]
  }
  return (r.buckets ?? []).filter((b) =>
    d.scope === 'all' || d.scope === 'unknown'
      ? true
      : b.id
        ? b.id.startsWith(`${d.scope}-`)
        : Boolean(b.group) && /^gemini\b/i.test(b.group ?? '') === (d.scope === 'gemini')
  )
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
export const demandReadingShowsRoom = (r?: Reading, d?: Demand) =>
  Boolean(
    r?.status === 'ok' && d?.scope !== 'unknown' && !demandReadingSpentUntil(r, d) && hasRoom(r, d)
  )
const fin = (n: number | null | undefined): n is number =>
  typeof n === 'number' && Number.isFinite(n)
export function evaluatePayerDemand(
  d: Demand,
  r: Reading,
  now: number,
  o: EvaluatePayerDemandOpts
): PayerDemandVerdict {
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
    return {
      status: 'spent',
      freesAt: unk ? null : known,
      ...(ret && { knownResetAt: ret }),
      ...(fU && { freshUntil: fU })
    }
  }
  const room = Boolean(fresh && d.scope !== 'unknown' && hasRoom(fresh, d))
  return { status: room ? 'room' : 'unknown', ...(room && fU ? { freshUntil: fU } : {}) }
}
export const earliestViablePayerResetAt = (vs: readonly PayerDemandVerdict[], now: number) => {
  const ok = vs.length > 0 && vs.every((v) => v.status === 'spent')
  const t = ok ? vs.flatMap((v) => (fin(v.freesAt) && v.freesAt > now ? [v.freesAt] : [])) : []
  return t.length ? Math.min(...t) : undefined
}
