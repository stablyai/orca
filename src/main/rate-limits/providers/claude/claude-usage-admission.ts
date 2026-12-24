import type {
  ClaudeResetGrantsState as GrantRaw,
  ProviderRateLimits as Base
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeOAuthCredentialReadResult as Cred } from './claude-oauth-credentials'
import { OAuthUsageError } from './claude-oauth-usage-error'
import * as H from './claude-usage-holds'

type Ep = 'base' | 'grant'
type Grant = GrantRaw | null
type Cached<T> = { d: string; epoch: number; id: number; at: number; value: T }
type Slot = { ep: number; last: string | null; b: Cached<Base> | null; g: Cached<Grant> | null }
type W<T> = [(v: T) => void, (e: unknown) => void, (() => void)?]
type Join<T> = (sig: AbortSignal | undefined, onAbort: () => T, onLeave?: () => void) => Promise<T>
type Cy = { k: string; s: number; ok: boolean; n: number; f: boolean }
type WMeta = { int: boolean; cancel?: () => boolean; dn?: (ms?: number) => void }
type Fl<T> = {
  k: string
  id: number
  fenced: boolean
  w: Set<WMeta>
  cy: Cy | null
  dn?: { r?: number }
  join: Join<Res<T>>
}
export type ClaudeDispatchHooks = {
  checkBeforeSend?: () => void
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
  /** A request that goes another route is not joined. */
  route?: string
  sig?: AbortSignal
  pace?: (signal: AbortSignal) => Promise<boolean>
  shouldCancelBeforeSend?: () => boolean
  onFreshDenial?: (retryAtMs?: number) => void
  run: (s: AbortSignal, h: ClaudeDispatchHooks) => Promise<DRes<T>>
}
type Cfg<T> = { live: Map<string, Fl<T>>; get: (s: Slot) => Cached<T> | null } & {
  set: (s: Slot, c: Cached<T>) => void
}
type CredFn = (signal: AbortSignal) => Promise<Cred>
type PostOut = 'rateLimited' | 'failed' | 'authError'
const FLIGHT_ABORT = new DOMException('Aborted', 'AbortError')
const [MAX_CRED_PRODUCERS, MAX_LIVE] = [8, 128]
const NO_TOK = { token: null, hasRefreshableCredentials: false } as const
const UNAVAIL = { ...NO_TOK, unavailable: true, source: 'none' } as const
const slots = new Map<string, Slot>()
const bCfg: Cfg<Base> = { live: new Map(), get: (s) => s.b, set: (s, c) => void (s.b = c) }
const gCfg: Cfg<Grant> = { live: new Map(), get: (s) => s.g, set: (s, c) => void (s.g = c) }
const pendingCreds = new Map<string, Join<Cred | null>>()
let [fid, outCreds, outHttp, gen] = [0, 0, 0, 0]
function joinable<T>(start: (s: AbortSignal) => Promise<T>, unlink: () => void): Join<T> {
  const [ac, ws] = [new AbortController(), new Set<W<T>>()]
  let done = false
  const fin = (fn: (w: W<T>) => void) =>
    void ((done = true), unlink(), ws.forEach((w) => (w[2]?.(), fn(w))), ws.clear())
  const [ok, bad] = [(v: T) => fin((w) => w[0](v)), (e: unknown) => fin((w) => w[1](e))]
  const p = Promise.resolve().then(() => start(ac.signal))
  void p.then(ok, bad)
  return (sig, onAbort, onLeave) =>
    sig?.aborted
      ? Promise.resolve(onAbort())
      : new Promise<T>((res, rej) => {
          const w: W<T> = [res, rej]
          const onSig = () =>
            void (
              ws.delete(w) &&
              (onLeave?.(), !ws.size && !done && (unlink(), ac.abort(FLIGHT_ABORT)), res(onAbort()))
            )
          const sub = () => (
            (w[2] = () => sig!.removeEventListener('abort', onSig)),
            sig!.addEventListener('abort', onSig, { once: true })
          )
          void (sig && sub(), ws.add(w))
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
const clearDeniedCache = (k: string, d: string, ep: Ep, st: number) => {
  const s = slots.get(k)
  if (s) {
    void ((st === 429 || (s.b?.d === d && (st !== 400 || ep === 'base'))) && (s.b = null))
    void ((st === 429 || (s.g?.d === d && (st !== 400 || ep === 'grant'))) && (s.g = null))
  }
}
const tryDecay = (c: Cy) =>
  void (!c.f && c.ok && c.n <= 0 && ((c.f = true), H.decayClaudeRateLimitStrike(c.k, c.s)))
export const finishClaudeBaseCycleGrant = (c: Cy | null | undefined, ok: boolean) =>
  void (c && ((c.f ||= !ok), (c.n = Math.max(0, c.n - 1)), tryDecay(c)))
export function readClaudeCredentialsShared(key: string, read: CredFn, sig?: AbortSignal) {
  let j = sig?.aborted ? undefined : pendingCreds.get(key)
  if (!sig?.aborted && !j && outCreds < MAX_CRED_PRODUCERS) {
    const [g, drop] = [gen, () => void (pendingCreds.get(key) === j && pendingCreds.delete(key))]
    const dec = () => void (g === gen && (outCreds = Math.max(0, outCreds - 1)))
    const p = (s: AbortSignal) => (s.aborted ? null : read(s))
    const run = (s: AbortSignal) => Promise.resolve(s).then(p).finally(dec)
    void ((outCreds += 1), pendingCreds.set(key, (j = joinable(run, drop))))
  }
  return sig?.aborted ? Promise.resolve(null) : j ? j(sig, () => null) : Promise.resolve(UNAVAIL)
}
async function admitEp<T>(a: EpArgs<Ep, T>, cfg: Cfg<T>): Promise<Res<T>> {
  const { k, d, ep: e, exp } = a
  const checkReady = (t: number): Res<T> | null => {
    if (a.sig?.aborted) {
      return { kind: 'aborted' }
    }
    const held = H.checkClaudeEndpointHold(k, d, e, exp, t)
    if (held) {
      return { kind: 'failed', ...held }
    }
    const s = slots.get(k)
    const c = s ? cfg.get(s) : null
    const okAge = c && t >= c.at && t - c.at < H.CACHE_RETENTION_MS
    const okReq = c && Math.min(t, a.at ?? t) - c.at < H.REUSE_WINDOW_MS
    return s && okAge && okReq && c.d === d && c.epoch === s.ep
      ? { kind: 'ok', outcome: 'cache-hit', value: c.value, ok: true, cycle: null }
      : null
  }
  const first = checkReady(Date.now())
  if (first) {
    return first
  }
  const fk = `${k}\0${d}\0${a.route ?? ''}`
  let fl = cfg.live.get(fk)
  if (!fl && a.pace) {
    // Pace only before an actual inactive dispatch; never park interactive flights behind this wait.
    const allowed = await a.pace(a.sig ?? new AbortController().signal)
    if (!allowed) {
      return { kind: 'aborted' }
    }
    const afterPace = checkReady(Date.now())
    if (afterPace) {
      return afterPace
    }
    fl = cfg.live.get(fk)
  }
  const leader = !fl
  if (!fl) {
    const now = Date.now()
    const resv = outHttp >= MAX_LIVE ? null : H.reserveClaudeHoldCapacity(k, d, e, exp, now)
    if (!resv?.ok) {
      return { kind: 'failed', ...(resv ? resv.hold : H.claudeCapacityHold()) }
    }
    const [g, ep0] = [gen, getSlot(k, now).ep]
    outHttp += 1
    const cy = e === 'base' ? { k, s: H.getClaudeRateLimitSeq(k), ok: false, n: 0, f: false } : null
    const f: Fl<T> = { k, id: ++fid, fenced: false, w: new Set(), cy, join: null! }
    const run = async (sig: AbortSignal): Promise<Res<T>> => {
      let dispatched = false
      const st: { s: ReturnType<typeof H.recordClaudeHttpDenialSync> } = { s: null }
      const deny = (status: number, o?: { ra?: string | number | null; msg?: string }) => {
        const rec = H.recordClaudeHttpDenialSync(k, d, e, status, o)
        if (rec) {
          void (clearDeniedCache(k, d, e, status), (f.dn = { r: rec.retryAtMs }))
          f.w.forEach((m) => m.dn?.(rec.retryAtMs))
        }
        return rec
      }
      const onHttpErrorResponse = (r: Response) => {
        st.s = deny(r.status, { ra: r.headers.get('retry-after') })
        return (err: OAuthUsageError) => st.s?.enrich(err.message)
      }
      const checkBeforeSend = () => {
        if (f.w.size > 0 && [...f.w].every((m) => !m.int && Boolean(m.cancel?.()))) {
          throw new H.ClaudeDispatchCancelledError()
        }
        H.assertClaudeEndpointAllowed(k, d, e, exp)
      }
      const hooks: ClaudeDispatchHooks = {
        checkBeforeSend,
        onBeforeDispatch: () => void (checkBeforeSend(), (dispatched = true)),
        onHttpErrorResponse
      }
      try {
        const res = sig.aborted ? { kind: 'aborted' as const } : await a.run(sig, hooks)
        if (res.kind === 'aborted') {
          return res
        }
        if (res.cacheable && !sig.aborted && !f.fenced && cfg.live.get(fk) === f) {
          H.clearClaudeBadRequestHold(k, e, d)
          const [t, s] = [Date.now(), getSlot(k, Date.now())]
          const okS = s.ep === ep0 && (!s.last || s.last === d) && (cfg.get(s)?.id ?? 0) <= f.id
          void (okS && cfg.set(s, { d, epoch: ep0, id: f.id, at: t, value: res.value }))
          void (f.cy && ((f.cy.ok = true), tryDecay(f.cy)))
        }
        const outcome: Out = st.s ? 'fresh-http-denial' : 'network-dispatched'
        const [ok, retryAtMs] = [res.cacheable || !!res.skipped, st.s?.retryAtMs]
        return { kind: 'ok', outcome, value: res.value, ok, retryAtMs, cycle: f.cy }
      } catch (err) {
        if (err instanceof H.ClaudeDispatchCancelledError) {
          return { kind: 'aborted' }
        }
        if (err instanceof H.ClaudeAdmissionHeldError) {
          const { admissionOutcome: outcome, retryAtMs } = err
          return { kind: 'failed', outcome, error: err, retryAtMs }
        }
        if (!st.s && err instanceof OAuthUsageError) {
          st.s = deny(err.status, { ra: err.retryAfterMs, msg: err.message })
        }
        const outcome: Out = st.s
          ? 'fresh-http-denial'
          : dispatched || err instanceof OAuthUsageError
            ? 'network-dispatched'
            : 'pre-dispatch-error'
        return { kind: 'failed', outcome, error: err, retryAtMs: st.s?.retryAtMs }
      } finally {
        void (resv.release(), decHttp(g))
      }
    }
    f.join = joinable(run, () => void (cfg.live.get(fk) === f && cfg.live.delete(fk)))
    cfg.live.set(fk, (fl = f))
  }
  if (a.sig?.aborted) {
    return { kind: 'aborted' }
  }
  const wm: WMeta = {
    int: !a.shouldCancelBeforeSend,
    cancel: a.shouldCancelBeforeSend,
    dn: a.onFreshDenial
  }
  const [cur, tracked] = [slots.get(k), Boolean(a.grant && fl.cy)]
  void (fl.w.add(wm), e === 'base' && cur && (cur.last = d), tracked && (fl.cy!.n += 1))
  void (fl.dn && a.onFreshDenial?.(fl.dn.r))
  const onLeave = () => void (fl.w.delete(wm), tracked && finishClaudeBaseCycleGrant(fl.cy, true))
  const s = await fl.join(a.sig, () => ({ kind: 'aborted' as const }), onLeave)
  if (s.kind !== 'ok') {
    void (s.kind === 'failed' && tracked && finishClaudeBaseCycleGrant(fl.cy, false))
    const keep = s.kind === 'aborted' || leader || s.outcome !== 'network-dispatched'
    return keep ? s : { ...s, outcome: 'coalesced' }
  }
  const out: Out =
    s.outcome === 'fresh-http-denial' ? s.outcome : leader ? 'network-dispatched' : 'coalesced'
  return { ...s, outcome: out, cycle: tracked ? fl.cy : null }
}
const decHttp = (g: number) => void (g === gen && (outHttp = Math.max(0, outHttp - 1)))
export function reserveClaudeResetPostAdmission(i?: H.ClaudeHomeIn, tok = '', t = Date.now()) {
  const [k, d] = [H.resolveClaudeUsageHomeKey(i), H.hashClaudeUsageToken(tok)]
  const held = H.checkClaudeEndpointHold(k, d, 'reset-post', true, t)
  const r =
    held || outHttp >= MAX_LIVE ? null : H.reserveClaudeHoldCapacity(k, d, 'reset-post', true, t)
  if (!r?.ok) {
    const s = (held ?? (r ? r.hold : H.claudeCapacityHold())).error.status
    const outcome: PostOut = s === 429 ? 'rateLimited' : s === 400 ? 'failed' : 'authError'
    return { allowed: false as const, outcome }
  }
  let [g, done] = [gen, false]
  outHttp += 1
  const release = () => void (!done && ((done = true), r.release(), decHttp(g)))
  return { allowed: true as const, homeKey: k, tokenDigest: d, release }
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
export const restoreClaudeBaseCacheAfterRefusedPost = (s0: Snap, denied?: string) => {
  const s = s0.prevBase ? slots.get(s0.homeKey) : undefined
  const ok = s && s.ep === s0.postEpoch && !s.b && (!denied || s0.prevBase!.d !== denied)
  void (ok && (s.b = { ...s0.prevBase!, epoch: s0.postEpoch }))
}
export { getClaudeUsageHostDenialSeq } from './claude-usage-holds'
export const clearClaudeUsageAdmissionForTests = () => {
  void (slots.clear(), bCfg.live.clear(), gCfg.live.clear(), pendingCreds.clear())
  void ((fid = outCreds = outHttp = 0), (gen += 1), H.resetClaudeUsageHolds())
}
