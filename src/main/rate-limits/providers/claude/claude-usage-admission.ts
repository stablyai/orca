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
type Slot = { ep: number; last: string | null; b: Cached<Base> | null; g: Cached<Grant> | null }
type W<T> = [(v: T) => void, (e: unknown) => void, (() => void)?]
type Join<T> = (sig: AbortSignal | undefined, onAbort: () => T, onLeave?: () => void) => Promise<T>
type Cy = { k: string; s: number; ok: boolean; n: number; f: boolean }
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
type EpArgs<E extends Ep, T> = { ep: E; k: string; d: string; exp: boolean; grant?: boolean } & {
  at?: number
  sig?: AbortSignal
  run: (s: AbortSignal, h: ClaudeDispatchHooks) => Promise<DRes<T>>
}
type Cfg<T> = {
  live: Map<string, Fl<T>>
  get: (s: Slot) => Cached<T> | null
  set: (s: Slot, c: Cached<T>) => void
}
type Cred = ClaudeOAuthCredentialReadResult
type CredFn = (signal: AbortSignal) => Promise<Cred>
const FLIGHT_ABORT = new DOMException('Aborted', 'AbortError')
const [MAX_AB_CREDS, MAX_LIVE] = [8, 128]
const UNAVAIL = {
  token: null,
  hasRefreshableCredentials: false,
  unavailable: true,
  source: 'none'
} as const
const slots = new Map<string, Slot>()
const bCfg: Cfg<Base> = { live: new Map(), get: (s) => s.b, set: (s, c) => void (s.b = c) }
const gCfg: Cfg<Grant> = { live: new Map(), get: (s) => s.g, set: (s, c) => void (s.g = c) }
const pendingCreds = new Map<string, Join<Cred | null>>()
let [fid, abCreds, gen] = [0, 0, 0]
function joinable<T>(
  start: (s: AbortSignal) => Promise<T>,
  unlink: () => void,
  onAb?: () => void
): Join<T> {
  const [ac, ws] = [new AbortController(), new Set<W<T>>()]
  let done = false
  const fin = (fn: (w: W<T>) => void) =>
    void ((done = true), unlink(), ws.forEach((w) => (w[2]?.(), fn(w))), ws.clear())
  const p = Promise.resolve().then(() => start(ac.signal))
  void p.then(
    (v) => fin((w) => w[0](v)),
    (e) => fin((w) => w[1](e))
  )
  return (sig, onAbort, onLeave) =>
    sig?.aborted
      ? Promise.resolve(onAbort())
      : new Promise<T>((res, rej) => {
          const w: W<T> = [res, rej]
          const onSig = () =>
            void (
              ws.delete(w) &&
              (onLeave?.(),
              !ws.size && !done && (unlink(), onAb?.(), ac.abort(FLIGHT_ABORT)),
              res(onAbort()))
            )
          if (sig) {
            w[2] = () => sig.removeEventListener('abort', onSig)
            sig.addEventListener('abort', onSig, { once: true })
          }
          ws.add(w)
        })
}
const getSlot = (key: string, t: number): Slot => {
  let s = slots.get(key)
  if (!s) {
    const exp = (c: Cached<unknown> | null) => !c || t - c.at >= H.CACHE_RETENTION_MS
    void (
      slots.size >= H.MAX_HOME_SLOTS &&
      (slots.forEach((v, k) => exp(v.b) && exp(v.g) && slots.delete(k)),
      slots.size >= H.MAX_HOME_SLOTS && slots.delete(slots.keys().next().value!))
    )
    slots.set(key, (s = { ep: 0, last: null, b: null, g: null }))
  }
  return s
}
const tryDecay = (c: Cy) =>
  void (!c.f && c.ok && c.n <= 0 && ((c.f = true), H.decayClaudeRateLimitStrike(c.k, c.s)))
export const finishClaudeBaseCycleGrant = (c: Cy | null | undefined, ok: boolean) =>
  void (c && ((c.f ||= !ok), (c.n = Math.max(0, c.n - 1)), tryDecay(c)))
export function readClaudeCredentialsShared(key: string, read: CredFn, sig?: AbortSignal) {
  if (sig?.aborted) {
    return Promise.resolve(null)
  }
  let j = pendingCreds.get(key)
  if (!j) {
    if (abCreds >= MAX_AB_CREDS || pendingCreds.size >= MAX_LIVE) {
      return Promise.resolve(UNAVAIL)
    }
    const g = gen
    let [ab, settled] = [false, false]
    const dec = () =>
      void ((settled = true), ab && g === gen && (abCreds = Math.max(0, abCreds - 1)))
    const f: Join<Cred | null> = joinable(
      (s) =>
        Promise.resolve()
          .then(() => (s.aborted ? null : read(s)))
          .finally(dec),
      () => void (pendingCreds.get(key) === f && pendingCreds.delete(key)),
      () => void (!settled && !ab && ((ab = true), (abCreds += 1)))
    )
    pendingCreds.set(key, (j = f))
  }
  return j(sig, () => null)
}
async function exec<T>(a: EpArgs<Ep, T>, cfg: Cfg<T>, f: Fl<T>, ep0: number, sig: AbortSignal) {
  const { k, d, ep: e, exp } = a
  const st: { sync: { retryAtMs?: number; enrich: (m: string) => void } | null } = { sync: null }
  try {
    const res = sig.aborted
      ? { kind: 'aborted' as const }
      : await a.run(sig, {
          onBeforeDispatch: () => H.assertClaudeEndpointAllowed(k, d, e, exp),
          onHttpErrorResponse: (r) => {
            const ra = r.headers.get('retry-after')
            st.sync = H.recordClaudeHttpDenialSync(k, d, e, r.status, { ra })
            return (err) => st.sync?.enrich(err.message)
          }
        })
    if (res.kind === 'aborted') {
      return res
    }
    if (res.cacheable && !sig.aborted && !f.fenced && cfg.live.get(`${k}\0${d}`) === f) {
      H.clearClaudeBadRequestHold(k, e, d)
      const [t, s] = [Date.now(), getSlot(k, Date.now())]
      const prev = cfg.get(s)
      const okS = s.ep === ep0 && (!s.last || s.last === d) && (!prev || prev.id <= f.id)
      void (okS && cfg.set(s, { d, epoch: ep0, id: f.id, at: t, value: res.value }))
      void (f.cy && ((f.cy.ok = true), tryDecay(f.cy)))
    }
    const out: Out = st.sync ? 'fresh-http-denial' : 'network-dispatched'
    const [ok, retryAtMs] = [res.cacheable || !!res.skipped, st.sync?.retryAtMs]
    return { kind: 'ok' as const, outcome: out, value: res.value, ok, retryAtMs, cycle: f.cy }
  } catch (err) {
    if (err instanceof H.ClaudeAdmissionHeldError) {
      const { admissionOutcome: outcome, retryAtMs } = err
      return { kind: 'failed' as const, outcome, error: err, retryAtMs }
    }
    if (!st.sync && err instanceof OAuthUsageError) {
      const o = { ra: err.retryAfterMs, msg: err.message }
      st.sync = H.recordClaudeHttpDenialSync(k, d, e, err.status, o)
    }
    const out: Out = st.sync ? 'fresh-http-denial' : 'network-dispatched'
    return { kind: 'failed' as const, outcome: out, error: err, retryAtMs: st.sync?.retryAtMs }
  }
}
async function admitEp<T>(a: EpArgs<Ep, T>, cfg: Cfg<T>): Promise<Res<T>> {
  if (a.sig?.aborted) {
    return { kind: 'aborted' }
  }
  const { k, d, ep: e, exp } = a
  const [now, slot] = [Date.now(), slots.get(k)]
  const held = H.checkClaudeEndpointHold(k, d, e, exp, now)
  if (held) {
    return { kind: 'failed', ...held }
  }
  const c = slot ? cfg.get(slot) : null
  const okAge = c && now >= c.at && now - c.at < H.CACHE_RETENTION_MS
  const okReq = c && Math.min(now, a.at ?? now) - c.at < H.REUSE_WINDOW_MS
  if (slot && okAge && okReq && c.d === d && c.epoch === slot.ep) {
    return { kind: 'ok', outcome: 'cache-hit', value: c.value, ok: true, cycle: null }
  }
  const fk = `${k}\0${d}`
  let fl = cfg.live.get(fk)
  const leader = !fl
  if (!fl) {
    if (cfg.live.size >= MAX_LIVE) {
      return { kind: 'failed', ...H.claudeCapacityHold() }
    }
    const s0 = getSlot(k, now)
    const cy = e === 'base' ? { k, s: H.getClaudeRateLimitSeq(k), ok: false, n: 0, f: false } : null
    const f: Fl<T> = { k, id: ++fid, fenced: false, cy, join: null! }
    f.join = joinable<Res<T>>(
      (sig) => exec(a, cfg, f, s0.ep, sig),
      () => void (cfg.live.get(fk) === f && cfg.live.delete(fk))
    )
    cfg.live.set(fk, (fl = f))
  }
  const cur = slots.get(k)
  void (e === 'base' && cur && (cur.last = d))
  const tracked = Boolean(a.grant && fl.cy)
  void (tracked && (fl.cy!.n += 1))
  const onLeave = tracked ? () => finishClaudeBaseCycleGrant(fl.cy, true) : undefined
  const s = await fl.join(a.sig, () => ({ kind: 'aborted' as const }), onLeave)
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
  return a.ep === 'base' ? admitEp(a, bCfg) : admitEp(a, gCfg)
}
export const invalidateClaudeUsageCacheForReset = (key: string) => {
  const drop = (m: Map<string, { k: string; fenced: boolean }>) =>
    m.forEach((f, fk) => void (f.k === key && ((f.fenced = true), m.delete(fk))))
  void (drop(bCfg.live), drop(gCfg.live))
  const s = slots.get(key)
  const prevBase = s?.b?.epoch === s?.ep ? (s?.b ?? null) : null
  void (s && ((s.ep += 1), (s.b = null), (s.g = null)))
  return { homeKey: key, postEpoch: s?.ep ?? 0, prevBase }
}
export function restoreClaudeBaseCacheAfterRefusedPost(s0: Snap, denied?: string) {
  const s = s0.prevBase ? slots.get(s0.homeKey) : undefined
  const ok = s && s.ep === s0.postEpoch && !s.b && (!denied || s0.prevBase!.d !== denied)
  void (ok && (s.b = { ...s0.prevBase!, epoch: s0.postEpoch }))
}
export const clearClaudeUsageAdmissionForTests = () => {
  void (slots.clear(), bCfg.live.clear(), gCfg.live.clear(), pendingCreds.clear())
  void ((fid = 0), (abCreds = 0), (gen += 1), H.resetClaudeUsageHolds())
}
