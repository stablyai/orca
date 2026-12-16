import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from './host-system-default-usage'
import type { AgentSessionUsageLimit as UsageLimit } from '../agent-session/failures/agent-session-usage-limit'
import type { AutomaticAccountSwitchProvider as P } from './automatic-switch-providers'

const DAY_FALLBACK_MS = 5 * 60 * 60 * 1000
const CLAUDE_B = new Set('c.5h c.7d c.fableWeekly c.ordinaryWeekly c.credits'.split(' '))
const FIXED: Partial<Record<P, readonly string[]>> = {
  claude: ['all', ...CLAUDE_B],
  codex: 'all x.credits x.w.300 x.w.10080 x.w.43200'.split(' '),
  antigravity: 'all a.all a.gemini a.gemini.5h a.gemini.weekly a.3p a.3p.5h a.3p.weekly'.split(' ')
}
const CODEX_W = /^x\.w\.([1-9]\d{0,6})$/
const AGY_B =
  /^a\.(?:all|gemini|3p|(?:gemini|3p)\.(?:5h|weekly)|id\.(?:all|gemini|3p)\.[A-Za-z0-9._-]{1,64})$/
const AGY_LEG = ['gemini', '3p', 'all'] as const
const DYN = new Map<P, WeakMap<object, ProviderCooldownIndex>>([
  ['codex', new WeakMap()],
  ['antigravity', new WeakMap()]
])
type Cut = Pick<UsageLimit, 'resetsAt' | 'blockers'> & { turnEndedAt: number }
type Updates = { explicit: Record<string, number>; guessed: Record<string, number> }
export type CooldownMap = Readonly<Record<string, number>>
export type CooldownPayer = { kind: 'system' } | { kind: 'managed'; id: string }
export type CooldownBucket = string
export type CooldownMark = { key: string; bucket: CooldownBucket; until: number; legacy: boolean }
export type ProviderCooldownIndex = Map<string, readonly CooldownMark[]>

const fin = (v: number | undefined): v is number => typeof v === 'number' && Number.isFinite(v)
const SYS: CooldownPayer = { kind: 'system' }
const agySuf = (s: string) => AGY_LEG.find((x) => s.endsWith(`:${x}`) && s.length > x.length + 1)
const AGY_PFX = 'auth:oauth-business:'
export const canonicalCooldownPayerId = (p: P, id: string) =>
  p === 'antigravity' ? id.replace(/^auth:oauth-business:(?!boot:)/, '') : id
const canon = canonicalCooldownPayerId
export const cooldownPayerMapKey = (x: CooldownPayer) => (x.kind === 'system' ? 's' : `m:${x.id}`)
const mkKey = cooldownPayerMapKey
export const hostCooldownPayer = (p: P, id?: string | null, cov = false) =>
  p !== 'antigravity' && (cov || id === null)
    ? SYS
    : id && id.length <= 256
      ? { kind: 'managed' as const, id: canon(p, id) }
      : undefined
function safePart(v: string, dec: boolean): string | undefined {
  try {
    const r = dec ? (v.length <= 768 ? decodeURIComponent(v) : '') : v
    const ok = r && r.length <= 256 && (!dec || encodeURIComponent(r) === v)
    return ok ? (dec ? r : encodeURIComponent(r)) : undefined
  } catch {
    return undefined
  }
}
const validB = (p: P, t: string) =>
  t === 'all' ||
  (p === 'claude'
    ? CLAUDE_B.has(t)
    : p === 'antigravity'
      ? AGY_B.test(t)
      : t === 'x.credits' || ((m) => m > 0 && m <= 525_600)(Number(CODEX_W.exec(t)?.[1] ?? 0)))
export const encodeAccountCooldownKey = (p: P, x: CooldownPayer, b = 'all') => {
  if (!validB(p, b)) {
    return undefined
  }
  if (x.kind === 'system') {
    return p !== 'antigravity' ? `v1:s:${b}` : undefined
  }
  const enc = safePart(canon(p, x.id), false)
  return enc ? `v1:m:${enc}:${b}` : undefined
}
const encKey = encodeAccountCooldownKey
export function decodeAccountCooldownKey(p: P, raw: string) {
  if (!raw || raw.length > 1024) {
    return undefined
  }
  const agy = p === 'antigravity'
  if (raw.startsWith('v1:')) {
    const pts = raw.split(':')
    const [, k, a, b] = pts
    const tok = k === 's' && pts.length === 3 ? a : k === 'm' && pts.length === 4 ? b : ''
    if (!tok || !validB(p, tok)) {
      return undefined
    }
    const id = k === 'm' ? safePart(a, true) : undefined
    const payer: CooldownPayer | undefined =
      k === 's' ? (agy ? undefined : SYS) : id ? { kind: 'managed', id: canon(p, id) } : undefined
    return payer ? { payer, bucket: tok, legacy: false } : undefined
  }
  if (!agy && raw === HOST_SYSTEM_DEFAULT_USAGE_IDS[p]) {
    return { payer: SYS, bucket: 'all', legacy: true }
  }
  const g = agy ? agySuf(raw) : undefined
  const id = canon(p, g ? raw.slice(0, -(g.length + 1)) : raw)
  const payer = id ? ({ kind: 'managed', id } as const) : undefined
  return payer ? { payer, bucket: g ? `a.${g}` : 'all', legacy: true } : undefined
}
export const effectiveCutCooldownResetAt = (cut: Cut, now: number) => {
  const fb = Math.min(cut.turnEndedAt, now) + DAY_FALLBACK_MS
  return cut.blockers?.length
    ? Math.max(...cut.blockers.map((b) => (fin(b.resetsAt) ? b.resetsAt : fb)))
    : fin(cut.resetsAt)
      ? cut.resetsAt
      : fb
}
export const mergeCooldownUpdates = (dst: Updates, src: Updates) => {
  for (const f of ['explicit', 'guessed'] as const) {
    Object.entries(src[f]).forEach(([k, u]) => (dst[f][k] = Math.max(dst[f][k] ?? 0, u)))
  }
}
export function cooldownUpdatesFromCut(p: P, x: CooldownPayer, cut: Cut, now: number, fbB = 'all') {
  const fb = Math.min(cut.turnEndedAt, now) + DAY_FALLBACK_MS
  const out: Updates = { explicit: {}, guessed: {} }
  const put = (has: boolean, k: string | undefined, u: number) => {
    if (k && u > now) {
      const m = has ? out.explicit : out.guessed
      m[k] = Math.max(m[k] ?? 0, u)
    }
  }
  const mapped = cut.blockers?.map((b) => {
    const cx =
      b.provider === 'codex' ? (b.scope === 'credits' ? 'x.credits' : `x.w.${b.minutes}`) : ''
    const t = p === 'claude' && b.provider === 'claude' ? `c.${b.scope}` : p === 'codex' ? cx : ''
    const u = fin(b.resetsAt) ? b.resetsAt : fb
    return [t ? encKey(p, x, t) : undefined, u, fin(b.resetsAt)] as const
  })
  if (mapped?.length && mapped.every(([k]) => k !== undefined)) {
    mapped.forEach(([k, u, has]) => put(has, k, u))
    return out
  }
  const has = cut.blockers?.length ? cut.blockers.some((b) => fin(b.resetsAt)) : fin(cut.resetsAt)
  put(has, encKey(p, x, fbB), effectiveCutCooldownResetAt(cut, now))
  return out
}
export const cooldownEntriesFromCut = (...a: Parameters<typeof cooldownUpdatesFromCut>) => {
  const u = cooldownUpdatesFromCut(...a)
  return { ...u.guessed, ...u.explicit }
}
export function indexProviderCooldowns(p: P, cd?: CooldownMap, only?: string) {
  const idx = new Map<string, CooldownMark[]>()
  for (const [key, until] of Object.entries(cd ?? {})) {
    const ok = (!only || (key.startsWith('v1:') && key.includes(only))) && fin(until)
    const d = ok ? decodeAccountCooldownKey(p, key) : undefined
    if (d) {
      const k = mkKey(d.payer)
      idx.set(k, [...(idx.get(k) ?? []), { key, bucket: d.bucket, until, legacy: d.legacy }])
    }
  }
  return idx
}
export function matchCooldownUntil(
  p: P,
  payers: readonly CooldownPayer[],
  cd: CooldownMap | ProviderCooldownIndex,
  now: number,
  applies: (b: CooldownBucket) => boolean
): number {
  let latest = 0
  if (cd instanceof Map) {
    for (const x of payers) {
      for (const m of cd.get(mkKey(x)) ?? []) {
        latest = m.until > latest && m.until > now && applies(m.bucket) ? m.until : latest
      }
    }
    return latest
  }
  const [agy, cache] = [p === 'antigravity', DYN.get(p)]
  const sysId = agy ? '' : HOST_SYSTEM_DEFAULT_USAGE_IDS[p]
  const hit = (k: string | undefined, b: CooldownBucket) => {
    const u = k && Object.hasOwn(cd, k) && applies(b) ? cd[k] : undefined
    latest = fin(u) && u > now ? Math.max(latest, u) : latest
  }
  let dyn = cache?.get(cd)
  if (cache && !dyn) {
    cache.set(cd, (dyn = indexProviderCooldowns(p, cd, agy ? ':a.id.' : ':x.w.')))
  }
  for (const x of payers) {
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
    const extra = dyn?.size ? dyn.get(isSys ? 's' : `m:${id}`) : undefined
    extra?.forEach((m) => hit(m.key, m.bucket))
  }
  return latest
}
export const prunePayerCooldowns = (
  p: P,
  cd: CooldownMap | undefined,
  ps: readonly (CooldownPayer | undefined)[]
) => {
  const targets = new Set(ps.filter((x) => x !== undefined).map(mkKey))
  const entries = cd && targets.size ? Object.entries(cd) : undefined
  const kept = entries?.filter(([k]) => {
    const d = decodeAccountCooldownKey(p, k)
    return !(d && targets.has(mkKey(d.payer)))
  })
  return kept && kept.length !== entries!.length ? Object.fromEntries(kept) : undefined
}
