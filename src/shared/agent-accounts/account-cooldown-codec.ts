import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from './host-system-default-usage'
import type { AgentSessionUsageLimit as UsageLimit } from '../agent-session/failures/agent-session-usage-limit'
import {
  DEFAULT_ACCOUNT_COOLDOWN_MS,
  type AutomaticAccountSwitchProvider as Provider
} from '../settings/host-owned-settings'

const CLAUDE_B = new Set('c.5h c.7d c.fableWeekly c.ordinaryWeekly c.credits'.split(' '))
const FIXED: Partial<Record<Provider, readonly string[]>> = {
  claude: ['all', ...CLAUDE_B],
  codex: 'all x.credits x.w.300 x.w.10080 x.w.43200'.split(' '),
  antigravity: 'all a.all a.gemini a.gemini.5h a.gemini.weekly a.3p a.3p.5h a.3p.weekly'.split(' ')
}
const CODEX_W = /^x\.w\.([1-9]\d{0,6})$/
const AGY_B =
  /^a\.(?:all|gemini|3p|(?:gemini|3p)\.(?:5h|weekly)|id\.(?:all|gemini|3p)\.[A-Za-z0-9._-]{1,64})$/
const AGY_LEG = ['gemini', '3p', 'all'] as const
const DYN = new Map<Provider, WeakMap<object, ProviderCooldownIndex>>([
  ['codex', new WeakMap()],
  ['antigravity', new WeakMap()]
])
type CutLike = Pick<UsageLimit, 'resetsAt' | 'blockers'> & { turnEndedAt: number }
export type CooldownMap = Readonly<Record<string, number>>
export type CooldownPayer = { kind: 'system' } | { kind: 'managed'; id: string }
export type CooldownBucket = string
export type CooldownMark = { key: string; bucket: CooldownBucket; until: number; legacy: boolean }
export type ProviderCooldownIndex = Map<string, readonly CooldownMark[]>

const finite = (v: number | undefined): v is number => typeof v === 'number' && Number.isFinite(v)
const SYS: CooldownPayer = { kind: 'system' }
const agySuffix = (s: string) => AGY_LEG.find((x) => s.endsWith(`:${x}`) && s.length > x.length + 1)
const AGY_PREFIX = 'auth:oauth-business:'
export const canonicalCooldownPayerId = (p: Provider, id: string) =>
  p === 'antigravity' ? id.replace(/^auth:oauth-business:(?!boot:)/, '') : id
export const cooldownPayerMapKey = (payer: CooldownPayer) =>
  payer.kind === 'system' ? 's' : `m:${payer.id}`
export const hostCooldownPayer = (p: Provider, id?: string | null, covered = false) =>
  p !== 'antigravity' && (covered || id === null)
    ? SYS
    : id && id.length <= 256
      ? { kind: 'managed' as const, id: canonicalCooldownPayerId(p, id) }
      : undefined
function safePart(v: string, dec: boolean): string | undefined {
  try {
    const r = dec ? (v.length <= 768 ? decodeURIComponent(v) : '') : v
    return !r || r.length > 256 || (dec && encodeURIComponent(r) !== v)
      ? undefined
      : dec
        ? r
        : encodeURIComponent(r)
  } catch {
    return undefined
  }
}
const validBucket = (p: Provider, t: string) =>
  t === 'all' ||
  (p === 'claude'
    ? CLAUDE_B.has(t)
    : p === 'antigravity'
      ? AGY_B.test(t)
      : t === 'x.credits' || ((m) => m > 0 && m <= 525_600)(Number(CODEX_W.exec(t)?.[1] ?? 0)))
export const encodeAccountCooldownKey = (p: Provider, payer: CooldownPayer, bucket = 'all') => {
  if (!validBucket(p, bucket)) {
    return undefined
  }
  if (payer.kind === 'system') {
    return p !== 'antigravity' ? `v1:s:${bucket}` : undefined
  }
  const enc = safePart(canonicalCooldownPayerId(p, payer.id), false)
  return enc ? `v1:m:${enc}:${bucket}` : undefined
}
export function decodeAccountCooldownKey(p: Provider, raw: string) {
  if (!raw || raw.length > 1024) {
    return undefined
  }
  const isAgy = p === 'antigravity'
  if (raw.startsWith('v1:')) {
    const pts = raw.split(':')
    const [, k, a, b] = pts
    const tok = k === 's' && pts.length === 3 ? a : k === 'm' && pts.length === 4 ? b : ''
    if (!tok || !validBucket(p, tok)) {
      return undefined
    }
    const id = k === 'm' ? safePart(a, true) : undefined
    const payer: CooldownPayer | undefined =
      k === 's'
        ? isAgy
          ? undefined
          : SYS
        : id
          ? { kind: 'managed', id: canonicalCooldownPayerId(p, id) }
          : undefined
    return payer ? { payer, bucket: tok, legacy: false } : undefined
  }
  if (!isAgy && raw === HOST_SYSTEM_DEFAULT_USAGE_IDS[p]) {
    return { payer: SYS, bucket: 'all', legacy: true }
  }
  const g = isAgy ? agySuffix(raw) : undefined
  const id = canonicalCooldownPayerId(p, g ? raw.slice(0, -(g.length + 1)) : raw)
  return id
    ? { payer: { kind: 'managed' as const, id }, bucket: g ? `a.${g}` : 'all', legacy: true }
    : undefined
}
export const effectiveCutCooldownResetAt = (cut: CutLike, now: number) => {
  const fb = Math.min(cut.turnEndedAt, now) + DEFAULT_ACCOUNT_COOLDOWN_MS
  return cut.blockers?.length
    ? Math.max(...cut.blockers.map((b) => (finite(b.resetsAt) ? b.resetsAt : fb)))
    : finite(cut.resetsAt)
      ? cut.resetsAt
      : fb
}
export function cooldownEntriesFromCut(
  p: Provider,
  payer: CooldownPayer,
  cut: CutLike,
  now: number,
  fallbackBucket = 'all'
): Record<string, number> {
  const fb = Math.min(cut.turnEndedAt, now) + DEFAULT_ACCOUNT_COOLDOWN_MS
  const enc = (t: string) => encodeAccountCooldownKey(p, payer, t)
  const mapped = cut.blockers?.map((b) => {
    const t =
      p === 'claude' && b.provider === 'claude'
        ? `c.${b.scope}`
        : p === 'codex' && b.provider === 'codex'
          ? b.scope === 'credits'
            ? 'x.credits'
            : `x.w.${b.minutes}`
          : ''
    return [t ? enc(t) : undefined, finite(b.resetsAt) ? b.resetsAt : fb] as const
  })
  if (mapped?.length && mapped.every(([k]) => k !== undefined)) {
    const out: Record<string, number> = {}
    for (const [k, u] of mapped) {
      if (k && u > now) {
        out[k] = Math.max(out[k] ?? 0, u)
      }
    }
    return out
  }
  const until = effectiveCutCooldownResetAt(cut, now)
  const key = until > now ? enc(fallbackBucket) : undefined
  return key ? { [key]: until } : {}
}
export function indexProviderCooldowns(p: Provider, cd?: CooldownMap, only?: string) {
  const index = new Map<string, CooldownMark[]>()
  for (const [key, until] of Object.entries(cd ?? {})) {
    const ok = !only || (key.startsWith('v1:') && key.includes(only))
    const dec = ok && finite(until) ? decodeAccountCooldownKey(p, key) : undefined
    if (dec) {
      const k = cooldownPayerMapKey(dec.payer)
      const list = index.get(k) ?? []
      list.push({ key, bucket: dec.bucket, until, legacy: dec.legacy })
      index.set(k, list)
    }
  }
  return index
}
export function matchCooldownUntil(
  p: Provider,
  payers: readonly CooldownPayer[],
  cd: CooldownMap | ProviderCooldownIndex,
  now: number,
  applies: (b: CooldownBucket) => boolean
): number {
  let latest = 0
  if (cd instanceof Map) {
    for (const payer of payers) {
      for (const m of cd.get(cooldownPayerMapKey(payer)) ?? []) {
        latest = m.until > latest && m.until > now && applies(m.bucket) ? m.until : latest
      }
    }
    return latest
  }
  const isAgy = p === 'antigravity'
  const sysId = isAgy ? '' : HOST_SYSTEM_DEFAULT_USAGE_IDS[p]
  const check = (k: string | undefined, b: CooldownBucket) => {
    const u = k && Object.hasOwn(cd, k) && applies(b) ? cd[k] : undefined
    latest = finite(u) && u > now ? Math.max(latest, u) : latest
  }
  const cache = DYN.get(p)
  let dyn = cache?.get(cd)
  if (cache && !dyn) {
    cache.set(cd, (dyn = indexProviderCooldowns(p, cd, isAgy ? ':a.id.' : ':x.w.')))
  }
  for (const payer of payers) {
    for (const b of FIXED[p] ?? ['all']) {
      check(encodeAccountCooldownKey(p, payer, b), b)
    }
    const isSys = payer.kind === 'system'
    const id = isSys ? '' : canonicalCooldownPayerId(p, payer.id)
    check(isSys ? sysId : undefined, 'all')
    if (id) {
      const bare = !id.startsWith('v1:') && (isAgy ? !agySuffix(id) : id !== sysId)
      const bases =
        isAgy && !id.startsWith(`${AGY_PREFIX}boot:`) ? [id, `${AGY_PREFIX}${id}`] : [id]
      for (const base of bases) {
        check(bare ? base : undefined, 'all')
        for (const g of isAgy ? AGY_LEG : []) {
          check(`${base}:${g}`, `a.${g}`)
        }
      }
    }
    for (const m of (dyn?.size ? dyn.get(isSys ? 's' : `m:${id}`) : undefined) ?? []) {
      check(m.key, m.bucket)
    }
  }
  return latest
}
export function prunePayerCooldowns(
  p: Provider,
  cd: CooldownMap | undefined,
  payers: readonly (CooldownPayer | undefined)[]
) {
  const targets = new Set(payers.filter((x) => x !== undefined).map(cooldownPayerMapKey))
  if (!cd || !targets.size) {
    return undefined
  }
  const kept = Object.entries(cd).filter(([k]) => {
    const dec = decodeAccountCooldownKey(p, k)
    return !(dec && targets.has(cooldownPayerMapKey(dec.payer)))
  })
  return kept.length === Object.keys(cd).length ? undefined : Object.fromEntries(kept)
}
