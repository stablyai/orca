import type {
  ClaudeResetGrantsState,
  ProviderRateLimits
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeOAuthCredentialReadResult } from './claude-oauth-credentials'
import { OAuthUsageError } from './claude-oauth-usage-error'
import * as H from './claude-usage-holds'

type Ep = 'base' | 'grant'
type Base = ProviderRateLimits
type Grant = ClaudeResetGrantsState | null
type Cached<T> = { d: string; epoch: number; id: number; at: number; value: T }
type Slot = {
  epoch: number
  last: string | null
  base: Cached<Base> | null
  grant: Cached<Grant> | null
}
type W<T> = [(v: T) => void, (e: unknown) => void, (() => void)?]
type Join<T> = (sig: AbortSignal | undefined, onAbort: () => T, onLeave?: () => void) => Promise<T>
type Cy = { k: string; s: number; ok: boolean; n: number; f: boolean }
export type ClaudeBaseCycle = Cy
type Fl<T> = { k: string; id: number; fenced: boolean; cy: Cy | null; join: Join<Res<T>> }
export type ClaudeDispatchHooks = {
  onBeforeDispatch: () => void
  onHttpErrorResponse: (response: Response) => (error: OAuthUsageError) => void
}
type Out = H.ClaudeUsageAdmissionOutcome
type Res<T> =
  | { kind: 'aborted' }
  | { kind: 'failed'; outcome: Out; error: unknown; retryAtMs?: number }
  | { kind: 'ok'; outcome: Out; value: T; ok: boolean; retryAtMs?: number; cycle?: Cy | null }
type Snap = ReturnType<typeof invalidateClaudeUsageCacheForReset>
export type ClaudeResetPostSnapshot = Snap
type DRes<T> = { kind: 'aborted' } | { kind: 'ok'; value: T; cacheable: boolean; skipped?: boolean }
type EpArgs<E extends Ep, T> = {
  endpoint: E
  homeKey: string
  tokenDigest: string
  explicit: boolean
  needsGrantCheck?: boolean
  requestedAt?: number
  signal?: AbortSignal
  dispatch: (s: AbortSignal, h: ClaudeDispatchHooks) => Promise<DRes<T>>
}
type Cfg<T> = {
  live: Map<string, Fl<T>>
  get: (s: Slot) => Cached<T> | null
  set: (s: Slot, c: Cached<T>) => void
}
const slots = new Map<string, Slot>()
const bCfg: Cfg<Base> = { live: new Map(), get: (s) => s.base, set: (s, c) => void (s.base = c) }
const gCfg: Cfg<Grant> = { live: new Map(), get: (s) => s.grant, set: (s, c) => void (s.grant = c) }
const pendingCreds = new Map<string, Join<ClaudeOAuthCredentialReadResult | null>>()
let fid = 0
function joinable<T>(start: (sig: AbortSignal) => Promise<T>, unlink: () => void): Join<T> {
  const ac = new AbortController()
  const ws = new Set<W<T>>()
  let done = false
  const settle = (fn: (w: W<T>) => void) => (
    (done = true),
    unlink(),
    ws.forEach((w) => (w[2]?.(), (w[2] = undefined), fn(w))),
    ws.clear()
  )
  void Promise.resolve()
    .then(() => start(ac.signal))
    .then(
      (v) => settle((w) => w[0](v)),
      (e) => settle((w) => w[1](e))
    )
  return (sig, onAbort, onLeave) =>
    sig?.aborted
      ? Promise.resolve(onAbort())
      : new Promise<T>((res, rej) => {
          const w: W<T> = [res, rej]
          const onSig = () =>
            void (
              ws.delete(w) &&
              ((w[2] = undefined),
              onLeave?.(),
              !ws.size && !done && (unlink(), ac.abort()),
              res(onAbort()))
            )
          void (
            sig &&
            ((w[2] = () => sig.removeEventListener('abort', onSig)),
            sig.addEventListener('abort', onSig, { once: true }))
          )
          ws.add(w)
        })
}
const getSlot = (key: string, t: number): Slot => {
  let s = slots.get(key)
  if (!s) {
    const exp = (c: Cached<unknown> | null) => !c || t - c.at >= H.CACHE_RETENTION_MS
    void (
      slots.size >= H.MAX_HOME_SLOTS &&
      (slots.forEach((v, k) => exp(v.base) && exp(v.grant) && slots.delete(k)),
      slots.size >= H.MAX_HOME_SLOTS && slots.delete(slots.keys().next().value!))
    )
    slots.set(key, (s = { epoch: 0, last: null, base: null, grant: null }))
  }
  return s
}
const tryDecay = (c: Cy) =>
  void (!c.f && c.ok && c.n <= 0 && ((c.f = true), H.decayClaudeRateLimitStrike(c.k, c.s)))
export const finishClaudeBaseCycleGrant = (c: Cy | null | undefined, ok: boolean) =>
  void (c && ((c.f ||= !ok), (c.n = Math.max(0, c.n - 1)), tryDecay(c)))
type CredFn = (signal: AbortSignal) => Promise<ClaudeOAuthCredentialReadResult>
export function readClaudeCredentialsShared(key: string, read: CredFn, sig?: AbortSignal) {
  if (sig?.aborted) {
    return Promise.resolve(null)
  }
  let j = pendingCreds.get(key)
  if (!j) {
    const f: Join<ClaudeOAuthCredentialReadResult | null> = joinable(
      (s) => (s.aborted ? Promise.resolve(null) : read(s)),
      () => void (pendingCreds.get(key) === f && pendingCreds.delete(key))
    )
    pendingCreds.set(key, (j = f))
  }
  return j(sig, () => null)
}
async function exec<T>(a: EpArgs<Ep, T>, cfg: Cfg<T>, f: Fl<T>, ep0: number, sig: AbortSignal) {
  const { homeKey: k, tokenDigest: d, endpoint: e, explicit } = a
  const sync: { v: { retryAtMs?: number; enrich: (m: string) => void } | null } = { v: null }
  try {
    const res = sig.aborted
      ? { kind: 'aborted' as const }
      : await a.dispatch(sig, {
          onBeforeDispatch: () => H.assertClaudeEndpointAllowed(k, d, e, explicit),
          onHttpErrorResponse: (r) => {
            sync.v = H.recordClaudeHttpDenialSync(k, d, e, r.status, r.headers.get('retry-after'))
            return (err) => sync.v?.enrich(err.message)
          }
        })
    if (res.kind === 'aborted') {
      return res
    }
    if (res.cacheable && !sig.aborted && !f.fenced && cfg.live.get(`${k}\0${d}`) === f) {
      H.clearClaudeBadRequestHold(k, e, d)
      const t = Date.now()
      const s = getSlot(k, t)
      const prev = cfg.get(s)
      const okS = s.epoch === ep0 && (!s.last || s.last === d) && (!prev || prev.id <= f.id)
      void (okS && cfg.set(s, { d, epoch: ep0, id: f.id, at: t, value: res.value }))
      void (f.cy && ((f.cy.ok = true), tryDecay(f.cy)))
    }
    const outcome: Out = sync.v ? 'fresh-http-denial' : 'network-dispatched'
    const ok = res.cacheable || !!res.skipped
    const retryAtMs = sync.v?.retryAtMs
    return { kind: 'ok' as const, outcome, value: res.value, ok, retryAtMs, cycle: f.cy }
  } catch (err) {
    if (err instanceof H.ClaudeAdmissionHeldError) {
      const { admissionOutcome: outcome, retryAtMs } = err
      return { kind: 'failed' as const, outcome, error: err, retryAtMs }
    }
    if (!sync.v && err instanceof OAuthUsageError) {
      sync.v = H.recordClaudeHttpDenialSync(k, d, e, err.status, err.retryAfterMs, err.message)
    }
    const outcome: Out = sync.v ? 'fresh-http-denial' : 'network-dispatched'
    return { kind: 'failed' as const, outcome, error: err, retryAtMs: sync.v?.retryAtMs }
  }
}
async function admitEp<T>(args: EpArgs<Ep, T>, cfg: Cfg<T>): Promise<Res<T>> {
  if (args.signal?.aborted) {
    return { kind: 'aborted' }
  }
  const { homeKey: k, tokenDigest: d, endpoint: e, explicit } = args
  const now = Date.now()
  const held = H.checkClaudeEndpointHold(k, d, e, explicit, now)
  if (held) {
    return { kind: 'failed', ...held }
  }
  const slot = slots.get(k)
  const c = slot ? cfg.get(slot) : null
  const okAge = c && now >= c.at && now - c.at < H.CACHE_RETENTION_MS
  const okReq = c && Math.min(now, args.requestedAt ?? now) - c.at < H.REUSE_WINDOW_MS
  if (slot && okAge && okReq && c.d === d && c.epoch === slot.epoch) {
    return { kind: 'ok', outcome: 'cache-hit', value: c.value, ok: true, cycle: null }
  }
  const fk = `${k}\0${d}`
  let fl = cfg.live.get(fk)
  const leader = !fl
  if (!fl) {
    const s0 = getSlot(k, now)
    void (e === 'base' && (s0.last = d))
    const cy = e === 'base' ? { k, s: H.getClaudeRateLimitSeq(k), ok: false, n: 0, f: false } : null
    const f: Fl<T> = { k, id: ++fid, fenced: false, cy, join: null! }
    f.join = joinable<Res<T>>(
      (sig) => exec(args, cfg, f, s0.epoch, sig),
      () => void (cfg.live.get(fk) === f && cfg.live.delete(fk))
    )
    cfg.live.set(fk, (fl = f))
  } else {
    void (e === 'base' && slot && (slot.last = d))
  }
  const tracked = Boolean(args.needsGrantCheck && fl.cy)
  void (tracked && (fl.cy!.n += 1))
  const onLeave = tracked ? () => finishClaudeBaseCycleGrant(fl.cy, true) : undefined
  const s = await fl.join(args.signal, () => ({ kind: 'aborted' as const }), onLeave)
  if (s.kind !== 'ok') {
    void (s.kind === 'failed' && tracked && finishClaudeBaseCycleGrant(fl.cy, false))
    return s.kind === 'aborted' || leader || s.outcome !== 'network-dispatched'
      ? s
      : { ...s, outcome: 'coalesced' }
  }
  const out: Out =
    s.outcome === 'fresh-http-denial' ? s.outcome : leader ? 'network-dispatched' : 'coalesced'
  return { ...s, outcome: out, cycle: tracked ? fl.cy : null }
}
export function admitClaudeRead(a: EpArgs<'base', Base>): Promise<Res<Base>>
export function admitClaudeRead(a: EpArgs<'grant', Grant>): Promise<Res<Grant>>
export function admitClaudeRead(a: EpArgs<'base', Base> | EpArgs<'grant', Grant>) {
  return a.endpoint === 'base' ? admitEp(a, bCfg) : admitEp(a, gCfg)
}
const allLive = () => [...bCfg.live.values(), ...gCfg.live.values()]
export const invalidateClaudeUsageCacheForReset = (key: string) => {
  allLive().forEach((f) => void (f.k === key && (f.fenced = true)))
  const s = slots.get(key)
  const prevBase = s?.base?.epoch === s?.epoch ? (s?.base ?? null) : null
  void (s && ((s.epoch += 1), (s.base = null), (s.grant = null)))
  return { homeKey: key, postEpoch: s?.epoch ?? 0, prevBase }
}
export function restoreClaudeBaseCacheAfterRefusedPost(s0: Snap, denied?: string) {
  const s = s0.prevBase ? slots.get(s0.homeKey) : undefined
  const ok = s && s.epoch === s0.postEpoch && !s.base && (!denied || s0.prevBase!.d !== denied)
  void (ok && (s.base = { ...s0.prevBase!, epoch: s0.postEpoch }))
}
export const clearClaudeUsageHomeForRemoval = (input: H.ClaudeUsageHomeInput) => {
  const k = H.resolveClaudeUsageHomeKey(input)
  void (!allLive().some((f) => f.k === k) && (slots.delete(k), H.resetClaudeUsageHolds(k)))
}
export const clearClaudeUsageAdmissionForTests = () => {
  void (slots.clear(), bCfg.live.clear(), gCfg.live.clear())
  void (pendingCreds.clear(), (fid = 0), H.resetClaudeUsageHolds())
}
