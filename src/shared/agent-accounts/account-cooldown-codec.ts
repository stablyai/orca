import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from './host-system-default-usage'
import type { AgentSessionUsageLimit as UsageLimit } from '../agent-session/failures/agent-session-usage-limit'
import type { AutomaticAccountSwitchProvider as P } from './automatic-switch-providers'
import { isFiniteNumber } from '../validation/finite-number'
const SYS_ID: Partial<Record<P, string>> = HOST_SYSTEM_DEFAULT_USAGE_IDS
const [DAY_MS, CODEX_W] = [5 * 60 * 60 * 1000, /^x\.w\.([1-9]\d{0,6})$/]
const CL_B = new Set('c.5h c.7d c.fableWeekly c.ordinaryWeekly c.credits'.split(' '))
const FIXED: Partial<Record<P, readonly string[]>> = {
  claude: ['all', ...CL_B],
  codex: 'all x.credits x.w.300 x.w.10080 x.w.43200'.split(' '),
  antigravity: 'all a.all a.gemini a.gemini.5h a.gemini.weekly a.3p a.3p.5h a.3p.weekly'.split(' ')
}
const AGY_B =
  /^a\.(?:all|gemini|3p|(?:gemini|3p)\.(?:5h|weekly)|id\.(?:all|gemini|3p)\.[A-Za-z0-9._-]{1,64})$/
const [AGY_LEG, AGY_PFX] = [['gemini', '3p', 'all'] as const, 'auth:oauth-business:']
type Dyn = WeakMap<object, ProviderCooldownIndex>
const DYN: Partial<Record<P, Dyn>> = { codex: new WeakMap(), antigravity: new WeakMap() }
type Cut = Pick<UsageLimit, 'resetsAt' | 'blockers'> & { turnEndedAt: number }
export type CooldownUpdates = Record<'explicit' | 'guessed' | 'refusedAt', Record<string, number>>
export type CooldownMap = Readonly<Record<string, number>>
export type CooldownPayer = { kind: 'system' } | { kind: 'managed'; id: string }
export type CooldownBucket = string
export type CooldownMark = { key: string; bucket: CooldownBucket; until: number; legacy: boolean }
export type ProviderCooldownIndex = Map<string, readonly CooldownMark[]>
type Payer = CooldownPayer
type CD = CooldownMap | ProviderCooldownIndex
type CM = CooldownMap | undefined
type Applies = (b: CooldownBucket) => boolean
const SYS: CooldownPayer = { kind: 'system' }
const agySuf = (s: string) => AGY_LEG.find((x) => s.endsWith(`:${x}`) && s.length > x.length + 1)
export const canonicalCooldownPayerId = (p: P, id: string) =>
  p === 'antigravity' ? id.replace(/^auth:oauth-business:(?!boot:)/, '') : id
export const cooldownPayerMapKey = (x: CooldownPayer) => (x.kind === 'system' ? 's' : `m:${x.id}`)
const [canon, mkKey] = [canonicalCooldownPayerId, cooldownPayerMapKey]
export const hostCooldownPayer = (p: P, id?: string | null, cov = false) =>
  p !== 'antigravity' && (cov || id === null)
    ? SYS
    : id && id.length <= 256
      ? { kind: 'managed' as const, id: canon(p, id) }
      : undefined
function safePart(v: string, dec: boolean): string | undefined {
  try {
    const r = dec ? (v.length <= 3072 ? decodeURIComponent(v) : '') : v
    const ok = r && r.length <= 256 && (!dec || encodeURIComponent(r) === v)
    return ok ? (dec ? r : encodeURIComponent(r)) : undefined
  } catch {
    return undefined
  }
}
export const modelBucket = (model: string) => `a.model.${safePart(model, false) ?? ''}`
const validB = (p: P, t: string) => {
  if (p === 'antigravity' && t.startsWith('a.model.')) {
    return !!safePart(t.slice(8), true)
  }
  const cx = t === 'x.credits' || ((m) => m > 0 && m <= 525_600)(Number(CODEX_W.exec(t)?.[1] ?? 0))
  return t === 'all' || (p === 'claude' ? CL_B.has(t) : p === 'antigravity' ? AGY_B.test(t) : cx)
}
export const encodeAccountCooldownKey = (p: P, x: Payer, b = 'all') => {
  const id = x.kind === 'managed' ? safePart(canon(p, x.id), false) : undefined
  const sys = p === 'antigravity' ? undefined : `v1:s:${b}`
  return !validB(p, b) ? undefined : x.kind === 'system' ? sys : id && `v1:m:${id}:${b}`
}
const encKey = encodeAccountCooldownKey
export function decodeAccountCooldownKey(p: P, raw: string) {
  const agy = p === 'antigravity'
  if (!raw || raw.length > 3200 || raw === SYS_ID[p]) {
    return raw && raw === SYS_ID[p] ? { payer: SYS, bucket: 'all', legacy: true } : undefined
  }
  if (raw.startsWith('v1:')) {
    const pts = raw.split(':')
    const [, k, a, b] = pts
    const tok = k === 's' && pts.length === 3 ? a : k === 'm' && pts.length === 4 ? b : ''
    const id = k === 'm' && tok && validB(p, tok) ? safePart(a, true) : undefined
    const payer: Payer | undefined =
      k === 's' ? (agy ? undefined : SYS) : id ? { kind: 'managed', id: canon(p, id) } : undefined
    return tok && validB(p, tok) && payer ? { payer, bucket: tok, legacy: false } : undefined
  }
  const g = agy ? agySuf(raw) : undefined
  const id = canon(p, g ? raw.slice(0, -(g.length + 1)) : raw)
  const b = g ? `a.${g}` : 'all'
  return id ? { payer: { kind: 'managed' as const, id }, bucket: b, legacy: true } : undefined
}
export const effectiveCutCooldownResetAt = (cut: Cut, now: number, bs = cut.blockers) => {
  const at = (r?: number) => (isFiniteNumber(r) ? r : Math.min(cut.turnEndedAt, now) + DAY_MS)
  return bs?.length ? Math.max(...bs.map((b) => at(b.resetsAt))) : at(cut.resetsAt)
}
export const emptyCooldownUpdates = (): CooldownUpdates => ({
  explicit: {},
  guessed: {},
  refusedAt: {}
})
export const mergeCooldownUpdates = (dst: CooldownUpdates, src: CooldownUpdates) =>
  (['explicit', 'guessed', 'refusedAt'] as const).forEach((f) =>
    Object.entries(src[f]).forEach(([k, u]) => (dst[f][k] = Math.max(dst[f][k] ?? 0, u)))
  )
export function cooldownUpdatesFromCut(p: P, x: CooldownPayer, cut: Cut, now: number, fbB = 'all') {
  const fb = Math.min(cut.turnEndedAt, now) + DAY_MS
  const out = emptyCooldownUpdates()
  const put = (has: boolean, k: string | undefined, u: number) => {
    const m = has ? out.explicit : out.guessed
    if (k && u > now) {
      m[k] = Math.max(m[k] ?? 0, u)
      out.refusedAt[k] = cut.turnEndedAt
    }
  }
  const mapped = cut.blockers?.map((b) => {
    const cx =
      b.provider !== 'codex' ? '' : b.scope === 'credits' ? 'x.credits' : `x.w.${b.minutes}`
    const t = p === 'claude' && b.provider === 'claude' ? `c.${b.scope}` : p === 'codex' ? cx : ''
    const [u, has] = isFiniteNumber(b.resetsAt) ? [b.resetsAt, true] : [fb, false]
    return [t ? encKey(p, x, t) : undefined, u, has] as const
  })
  if (mapped?.length && mapped.every(([k]) => k !== undefined)) {
    return (mapped.forEach(([k, u, has]) => put(has, k, u)), out)
  }
  const has = cut.blockers?.length
    ? cut.blockers.every((b) => isFiniteNumber(b.resetsAt))
    : isFiniteNumber(cut.resetsAt)
  return (put(has, encKey(p, x, fbB), effectiveCutCooldownResetAt(cut, now)), out)
}
export function indexProviderCooldowns(p: P, cd?: CooldownMap, only?: string) {
  const idx = new Map<string, CooldownMark[]>()
  for (const [key, until] of Object.entries(cd ?? {})) {
    const ok = (!only || (key.startsWith('v1:') && key.includes(only))) && isFiniteNumber(until)
    const d = ok ? decodeAccountCooldownKey(p, key) : undefined
    if (d) {
      const k = mkKey(d.payer)
      idx.set(k, [...(idx.get(k) ?? []), { key, bucket: d.bucket, until, legacy: d.legacy }])
    }
  }
  return idx
}
export function matchCooldownUntil(p: P, ps: readonly Payer[], cd: CD, now: number, ok: Applies) {
  let latest = 0
  if (cd instanceof Map) {
    for (const x of ps) {
      for (const m of cd.get(mkKey(x)) ?? []) {
        latest = m.until > latest && m.until > now && ok(m.bucket) ? m.until : latest
      }
    }
    return latest
  }
  const [agy, c, sysId] = [p === 'antigravity', DYN[p], SYS_ID[p] ?? '']
  const hit = (k: string | undefined, b: CooldownBucket) => {
    const u = k && Object.hasOwn(cd, k) && ok(b) ? cd[k] : undefined
    latest = isFiniteNumber(u) && u > now ? Math.max(latest, u) : latest
  }
  const idxOf = indexProviderCooldowns
  const dyn = c && (c.get(cd) ?? c.set(cd, idxOf(p, cd, agy ? ':a.' : ':x.w.')).get(cd))
  for (const x of ps) {
    ;(FIXED[p] ?? ['all']).forEach((b) => hit(encKey(p, x, b), b))
    const [isSys, id] = [x.kind === 'system', x.kind === 'system' ? '' : canon(p, x.id)]
    hit(isSys ? sysId : undefined, 'all')
    if (id) {
      const bare = !id.startsWith('v1:') && (agy ? !agySuf(id) : id !== sysId)
      const bases = agy && !id.startsWith(`${AGY_PFX}boot:`) ? [id, `${AGY_PFX}${id}`] : [id]
      bases.forEach((base) => {
        hit(bare ? base : undefined, 'all')
        ;(agy ? AGY_LEG : []).forEach((g) => hit(`${base}:${g}`, `a.${g}`))
      })
    }
    dyn?.get(isSys ? 's' : `m:${id}`)?.forEach((m) => hit(m.key, m.bucket))
  }
  return latest
}
export const prunePayerCooldowns = (p: P, cd: CM, ps: readonly (Payer | undefined)[]) => {
  const targets = new Set(ps.filter((x) => x !== undefined).map(mkKey))
  const entries = cd && targets.size ? Object.entries(cd) : undefined
  const hit = (k: string, d = decodeAccountCooldownKey(p, k)) => d && targets.has(mkKey(d.payer))
  const kept = entries?.filter(([k]) => !hit(k))
  return kept && kept.length !== entries!.length ? Object.fromEntries(kept) : undefined
}
