import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from './host-system-default-usage'
import type { AgentSessionUsageLimit as UsageLimit } from '../agent-session/failures/agent-session-usage-limit'
import {
  DEFAULT_ACCOUNT_COOLDOWN_MS,
  type AutomaticAccountSwitchProvider as Provider
} from '../settings/host-owned-settings'

const MAX_ID = 256
const CLAUDE_B = new Set(['c.5h', 'c.7d', 'c.fableWeekly', 'c.ordinaryWeekly', 'c.credits'])
const CODEX_W = /^x\.w\.([1-9]\d{0,6})$/
const AGY_B =
  /^a\.(?:all|gemini|3p|(?:gemini|3p)\.(?:5h|weekly)|id\.(?:all|gemini|3p)\.[a-z0-9._-]{1,64})$/i
const AGY_LEG = ['gemini', '3p', 'all'] as const
type CutLike = Pick<UsageLimit, 'resetsAt' | 'blockers'> & { turnEndedAt: number }
export type CooldownPayer = { kind: 'system' } | { kind: 'managed'; id: string }
export type CooldownBucket = string
export type CooldownMark = { key: string; bucket: CooldownBucket; until: number; legacy: boolean }
export type ProviderCooldownIndex = Map<string, readonly CooldownMark[]>

const finite = (v: number | undefined): v is number => typeof v === 'number' && Number.isFinite(v)
const SYS: CooldownPayer = { kind: 'system' }
const mk = (payer: CooldownPayer, bucket: string, legacy: boolean) => ({ payer, bucket, legacy })
export const canonicalCooldownPayerId = (p: Provider, id: string) =>
  p === 'antigravity' ? id.replace(/^auth:oauth-business:(?!boot:)/, '') : id
export const cooldownPayerMapKey = (payer: CooldownPayer) =>
  payer.kind === 'system' ? 's' : `m:${payer.id}`
export const hostCooldownPayer = (p: Provider, id?: string | null, covered = false) => {
  if (p !== 'antigravity' && (covered || id === null)) {
    return SYS
  }
  return id && id.length <= MAX_ID
    ? { kind: 'managed' as const, id: canonicalCooldownPayerId(p, id) }
    : undefined
}
function safePart(v: string, dec: boolean): string | undefined {
  try {
    const r = dec ? (v.length <= MAX_ID * 3 ? decodeURIComponent(v) : '') : v
    if (!r || r.length > MAX_ID || (dec && encodeURIComponent(r) !== v)) {
      return undefined
    }
    return dec ? r : encodeURIComponent(r)
  } catch {
    return undefined
  }
}
const validBucket = (p: Provider, t: string) => {
  if (t === 'all' || (p === 'codex' && t === 'x.credits')) {
    return true
  }
  const m = p === 'codex' ? Number(CODEX_W.exec(t)?.[1] ?? 0) : 0
  return p === 'claude'
    ? CLAUDE_B.has(t)
    : p === 'antigravity'
      ? AGY_B.test(t)
      : m > 0 && m <= 525_600
}
export function encodeAccountCooldownKey(p: Provider, payer: CooldownPayer, bucket = 'all') {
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
  if (raw.startsWith('v1:')) {
    const [, kind, a, b, extra] = raw.split(':')
    const tok = kind === 's' && !b ? a : kind === 'm' && !extra ? b : ''
    if (!tok || !validBucket(p, tok)) {
      return undefined
    }
    if (kind === 's') {
      return p !== 'antigravity' ? mk(SYS, tok, false) : undefined
    }
    const id = kind === 'm' ? safePart(a, true) : undefined
    return id ? mk({ kind: 'managed', id: canonicalCooldownPayerId(p, id) }, tok, false) : undefined
  }
  if (p !== 'antigravity' && raw === HOST_SYSTEM_DEFAULT_USAGE_IDS[p]) {
    return mk(SYS, 'all', true)
  }
  const g =
    p === 'antigravity'
      ? AGY_LEG.find((x) => raw.endsWith(`:${x}`) && raw.length > x.length + 1)
      : undefined
  const id = canonicalCooldownPayerId(p, g ? raw.slice(0, -(g.length + 1)) : raw)
  return id ? mk({ kind: 'managed', id }, g ? `a.${g}` : 'all', true) : undefined
}
export function effectiveCutCooldownResetAt(cut: CutLike, now: number): number {
  const fb = Math.min(cut.turnEndedAt, now) + DEFAULT_ACCOUNT_COOLDOWN_MS
  const bs = cut.blockers
  if (bs?.length) {
    return Math.max(...bs.map((b) => (finite(b.resetsAt) ? b.resetsAt : fb)))
  }
  return finite(cut.resetsAt) ? cut.resetsAt : fb
}
export function cooldownEntriesFromCut(
  p: Provider,
  payer: CooldownPayer,
  cut: CutLike,
  now: number,
  fallbackBucket = 'all'
): Record<string, number> {
  const fb = Math.min(cut.turnEndedAt, now) + DEFAULT_ACCOUNT_COOLDOWN_MS
  const mapped = cut.blockers?.map((b) => {
    const t =
      p === 'claude' && b.provider === 'claude'
        ? `c.${b.scope}`
        : p === 'codex' && b.provider === 'codex'
          ? b.scope === 'credits'
            ? 'x.credits'
            : `x.w.${b.minutes}`
          : ''
    return [
      t ? encodeAccountCooldownKey(p, payer, t) : undefined,
      finite(b.resetsAt) ? b.resetsAt : fb
    ] as const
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
  const key = until > now ? encodeAccountCooldownKey(p, payer, fallbackBucket) : undefined
  return key ? { [key]: until } : {}
}
export function indexProviderCooldowns(
  p: Provider,
  cd?: Readonly<Record<string, number>>
): ProviderCooldownIndex {
  const index = new Map<string, CooldownMark[]>()
  for (const [key, until] of Object.entries(cd ?? {})) {
    const dec = finite(until) ? decodeAccountCooldownKey(p, key) : undefined
    if (dec) {
      const mk = cooldownPayerMapKey(dec.payer)
      index.set(mk, [
        ...(index.get(mk) ?? []),
        { key, bucket: dec.bucket, until, legacy: dec.legacy }
      ])
    }
  }
  return index
}
export function prunePayerCooldowns(
  p: Provider,
  cd: Readonly<Record<string, number>> | undefined,
  payers: readonly (CooldownPayer | undefined)[]
): Record<string, number> | undefined {
  const active = payers.filter((x): x is CooldownPayer => x !== undefined)
  if (!cd || !active.length) {
    return undefined
  }
  const targets = new Set(active.map(cooldownPayerMapKey))
  const ids = new Set(
    active.flatMap((x) => (x.kind === 'managed' ? [canonicalCooldownPayerId(p, x.id)] : []))
  )
  const kept = Object.entries(cd).filter(([k]) => {
    const dec = decodeAccountCooldownKey(p, k)
    return (
      !(dec && targets.has(cooldownPayerMapKey(dec.payer))) &&
      !(p === 'antigravity' && ids.has(canonicalCooldownPayerId(p, k)))
    )
  })
  return kept.length === Object.keys(cd).length ? undefined : Object.fromEntries(kept)
}
