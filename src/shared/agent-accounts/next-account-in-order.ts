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
  payers?: readonly (CooldownPayer | undefined)[]
  cd?: CooldownMap | ProviderCooldownIndex
  auth?: { lastAuthenticatedAt: number }
  staleMs: number
  allowOverage?: boolean
  retainStale?: boolean
}
export const isFableModel = (model: string | undefined) => FABLE_RE.test(model?.trim() ?? '')
export function deriveAccountQuotaDemand(input: {
  provider: Provider
  model?: string
  group?: string
  integration?: string
}): AccountQuotaDemand {
  const [ig, m, g] = [input.integration?.trim(), input.model?.trim(), input.group?.trim()]
  let scope: AccountQuotaDemand['scope'] = g === 'unknown' ? 'unknown' : 'all'
  if (input.provider === 'claude') {
    scope =
      g === 'unknown' || g === 'all'
        ? g
        : g === 'fable' || isFableModel(m || g)
          ? 'fable'
          : 'ordinary'
  } else if (input.provider === 'antigravity') {
    scope = g === 'gemini' || g === '3p' ? g : 'unknown'
    if (!g) {
      const gem = ig === 'google' || Boolean(m && GEM_RE.test(m))
      const tp = ig === 'anthropic' || ig === 'openai' || Boolean(m && TP_RE.test(m))
      scope = gem ? 'gemini' : tp ? '3p' : 'unknown'
    }
  }
  return { provider: input.provider, scope, ...(ig ? { integration: ig } : {}) }
}
export const combineAccountQuotaDemands = (
  p: Provider,
  ds: readonly AccountQuotaDemand[]
): AccountQuotaDemand =>
  !ds.length
    ? deriveAccountQuotaDemand({ provider: p })
    : ds.every((d) => d.scope === ds[0].scope && d.integration === ds[0].integration)
      ? ds[0]
      : {
          provider: p,
          scope: p === 'antigravity' || ds.some((d) => d.scope === 'unknown') ? 'unknown' : 'all'
        }
export const bucketAppliesToDemand = (p: Provider, b: CooldownBucket, d: AccountQuotaDemand) => {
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
export function payerCooldownUntil(
  p: Provider,
  payers: readonly (CooldownPayer | undefined)[],
  demand: AccountQuotaDemand,
  cd: CooldownMap | ProviderCooldownIndex | undefined,
  now: number
): number | undefined {
  const active = payers.filter((x): x is CooldownPayer => x !== undefined)
  const latest =
    cd && active.length
      ? matchCooldownUntil(p, active, cd, now, (b) => bucketAppliesToDemand(p, b, demand))
      : 0
  return latest > now ? latest : undefined
}
export function isHostAccountCoolingDown(
  p: Provider,
  id: string | null,
  cd: CooldownMap | undefined,
  now: number,
  model?: string
) {
  const d = deriveAccountQuotaDemand({ provider: p, model })
  return payerCooldownUntil(p, [hostCooldownPayer(p, id)], d, cd, now) !== undefined
}
type Reading = ProviderRateLimits | null | undefined
const demandWindows = (r: ProviderRateLimits, d?: AccountQuotaDemand) =>
  d?.provider !== 'antigravity'
    ? [
        r.session,
        r.weekly,
        r.monthly,
        d?.provider === 'claude' && d.scope !== 'ordinary' ? r.fableWeekly : null
      ]
    : (r.buckets ?? []).filter((b) =>
        d.scope === 'all' || d.scope === 'unknown'
          ? true
          : b.id
            ? b.id.startsWith(`${d.scope}-`)
            : Boolean(b.group) && /^gemini\b/i.test(b.group ?? '') === (d.scope === 'gemini')
      )
const hasRoom = (r: ProviderRateLimits, d?: AccountQuotaDemand) =>
  d?.provider === 'antigravity'
    ? demandWindows(r, d).some((b) => b != null && b.usedPercent < 100)
    : rateLimitShowsRoom(r) ||
      (d?.provider === 'claude' && d.scope === 'fable' && (r.fableWeekly?.usedPercent ?? 100) < 100)
export const demandReadingSpentUntil = (r: Reading, d?: AccountQuotaDemand, at = Infinity) =>
  !r || r.status !== 'ok' || overageCarriesTurns(r.extraUsage)
    ? undefined
    : spentLimitWindowsUntil(demandWindows(r, d), at)
export const demandReadingShowsRoom = (r?: Reading, d?: AccountQuotaDemand) =>
  Boolean(
    r?.status === 'ok' && d?.scope !== 'unknown' && !demandReadingSpentUntil(r, d) && hasRoom(r, d)
  )
const fin = (n: number | null | undefined): n is number =>
  typeof n === 'number' && Number.isFinite(n)
export function evaluatePayerDemand(
  demand: AccountQuotaDemand,
  r: Reading,
  now: number,
  opts: EvaluatePayerDemandOpts
): PayerDemandVerdict {
  const p = demand.provider
  const cdUntil = opts.payers ? payerCooldownUntil(p, opts.payers, demand, opts.cd, now) : undefined
  const ok = r?.status === 'ok' && (p !== 'antigravity' || r.error === null) ? r : null
  const fresh = ok && now - ok.updatedAt <= opts.staleMs ? ok : null
  const sameGen = !opts.auth || !ok || ok.updatedAt >= opts.auth.lastAuthenticatedAt
  const active = fresh ?? (opts.retainStale !== false && ok && sameGen ? ok : null)
  const overage = Boolean(
    (opts.allowOverage && active && overageCarriesTurns(active.extraUsage)) ||
    (p === 'antigravity' && active?.extraUsage?.enabled)
  )
  let [unknown, rKnown] = [false, 0]
  for (const w of active && !overage ? demandWindows(active, demand) : []) {
    if (w && w.usedPercent >= 100) {
      unknown ||= Boolean(fresh) && !fin(w.resetsAt)
      rKnown = fin(w.resetsAt) && w.resetsAt > now ? Math.max(rKnown, w.resetsAt) : rKnown
    }
  }
  const known = Math.max(cdUntil ?? 0, rKnown) || undefined
  const retained = Math.max(cdUntil ?? 0, sameGen ? rKnown : 0) || undefined
  const freshUntil = fresh ? fresh.updatedAt + opts.staleMs + 1 : undefined
  if (unknown || known !== undefined) {
    return {
      status: 'spent',
      freesAt: unknown ? null : known,
      ...(retained && { knownResetAt: retained }),
      ...(freshUntil && { freshUntil })
    }
  }
  const room = Boolean(fresh && demand.scope !== 'unknown' && hasRoom(fresh, demand))
  return { status: room ? 'room' : 'unknown', ...(room && freshUntil ? { freshUntil } : {}) }
}
export const earliestViablePayerResetAt = (vs: readonly PayerDemandVerdict[], now: number) => {
  if (!vs.length || vs.some((v) => v.status !== 'spent')) {
    return undefined
  }
  const t = vs.flatMap((v) => (fin(v.freesAt) && v.freesAt > now ? [v.freesAt] : []))
  return t.length ? Math.min(...t) : undefined
}
