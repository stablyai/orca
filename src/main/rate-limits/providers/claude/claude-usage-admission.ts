import type { ProviderRateLimits as Base } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeOAuthCredentialReadResult as Cred } from './claude-oauth-credentials'
import { OAuthUsageError } from './claude-oauth-usage-error'
import * as H from './claude-usage-holds'

type Cached = { d: string; id: number; at: number; value: Base }
type Slot = { last: string | null; b: Cached | null }
type W<T> = [(v: T) => void, (e: unknown) => void, (() => void)?]
type Join<T> = (sig: AbortSignal | undefined, onAbort: () => T, onLeave?: () => void) => Promise<T>
type WMeta = { int: boolean; cancel?: () => boolean; dn?: (ms?: number, strikes?: number) => void }
type Fl = {
  id: number
  w: Set<WMeta>
  dn?: { r?: number; n?: number }
  join: Join<Res>
}
type ClaudeDispatchHooks = {
  checkBeforeSend?: () => void
  onBeforeDispatch: () => void
  onHttpErrorResponse: (response: Response) => (error: OAuthUsageError) => void
}
type Out = H.ClaudeUsageAdmissionOutcome
type Res =
  | { kind: 'aborted' }
  | { kind: 'failed'; outcome: Out; error: unknown; retryAtMs?: number; refusedAt?: number }
  | { kind: 'ok'; outcome: Out; value: Base }
type DRes = { kind: 'aborted' } | { kind: 'ok'; value: Base; cacheable: boolean }
type ReadArgs = { k: string; d: string; exp: boolean } & {
  at?: number
  sig?: AbortSignal
  pace?: (signal: AbortSignal) => Promise<boolean>
  shouldCancelBeforeSend?: () => boolean
  onFreshDenial?: (retryAtMs?: number, strikes?: number) => void
  run: (s: AbortSignal, h: ClaudeDispatchHooks) => Promise<DRes>
}
type CredFn = (signal: AbortSignal) => Promise<Cred>
const FLIGHT_ABORT = new DOMException('Aborted', 'AbortError')
const [MAX_CRED_PRODUCERS, MAX_LIVE] = [8, 128]
const NO_TOK = { token: null, hasRefreshableCredentials: false } as const
const UNAVAIL = { ...NO_TOK, unavailable: true, source: 'none' } as const
const slots = new Map<string, Slot>()
const live = new Map<string, Fl>()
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
    const exp = (c: Cached | null) => !c || t - c.at >= H.CACHE_RETENTION_MS
    void (
      slots.size >= H.MAX_HOME_SLOTS &&
      (slots.forEach((v, k) => exp(v.b) && slots.delete(k)),
      slots.size >= H.MAX_HOME_SLOTS && slots.delete(slots.keys().next().value!))
    )
    slots.set(key, (s = { last: null, b: null }))
  }
  return s
}
const clearDeniedCache = (k: string, d: string, st: number) => {
  const s = slots.get(k)
  void (s && (st === 429 || s.b?.d === d) && (s.b = null))
}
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
export async function admitClaudeRead(a: ReadArgs): Promise<Res> {
  const { k, d, exp } = a
  const checkReady = (t: number): Res | null => {
    if (a.sig?.aborted) {
      return { kind: 'aborted' }
    }
    const held = H.checkClaudeEndpointHold(k, d, exp, t)
    if (held) {
      return { kind: 'failed', ...held }
    }
    const c = slots.get(k)?.b
    const okAge = c && t >= c.at && t - c.at < H.CACHE_RETENTION_MS
    const okReq = c && Math.min(t, a.at ?? t) - c.at < H.REUSE_WINDOW_MS
    return okAge && okReq && c.d === d ? { kind: 'ok', outcome: 'cache-hit', value: c.value } : null
  }
  const first = checkReady(Date.now())
  if (first) {
    return first
  }
  const fk = `${k}\0${d}`
  let fl = live.get(fk)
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
    fl = live.get(fk)
  }
  const leader = !fl
  if (!fl) {
    const now = Date.now()
    const resv = outHttp >= MAX_LIVE ? null : H.reserveClaudeHoldCapacity(k, d, exp, now)
    if (!resv?.ok) {
      return { kind: 'failed', ...(resv ? resv.hold : H.claudeCapacityHold()) }
    }
    const [g, seq] = [gen, H.getClaudeRateLimitSeq(k)]
    void getSlot(k, now)
    outHttp += 1
    const f: Fl = { id: ++fid, w: new Set(), join: null! }
    const run = async (sig: AbortSignal): Promise<Res> => {
      let dispatched = false
      const st: { s: ReturnType<typeof H.recordClaudeHttpDenialSync> } = { s: null }
      const deny = (status: number, o?: { ra?: string | number | null; msg?: string }) => {
        const rec = H.recordClaudeHttpDenialSync(k, d, status, o)
        if (rec) {
          void (clearDeniedCache(k, d, status), (f.dn = { r: rec.retryAtMs, n: rec.strikes }))
          f.w.forEach((m) => m.dn?.(rec.retryAtMs, rec.strikes))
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
        H.assertClaudeEndpointAllowed(k, d, exp)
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
        if (res.cacheable && !sig.aborted && live.get(fk) === f) {
          H.clearClaudeRetriedHold(k, d)
          const [t, s] = [Date.now(), getSlot(k, Date.now())]
          const okS = (!s.last || s.last === d) && (s.b?.id ?? 0) <= f.id
          void (okS && (s.b = { d, id: f.id, at: t, value: res.value }))
          H.decayClaudeRateLimitStrike(k, seq)
        }
        const outcome: Out = st.s ? 'fresh-http-denial' : 'network-dispatched'
        return { kind: 'ok', outcome, value: res.value }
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
    f.join = joinable(run, () => void (live.get(fk) === f && live.delete(fk)))
    live.set(fk, (fl = f))
  }
  if (a.sig?.aborted) {
    return { kind: 'aborted' }
  }
  const wm: WMeta = {
    int: !a.shouldCancelBeforeSend,
    cancel: a.shouldCancelBeforeSend,
    dn: a.onFreshDenial
  }
  const cur = slots.get(k)
  void (fl.w.add(wm), cur && (cur.last = d))
  void (fl.dn && a.onFreshDenial?.(fl.dn.r, fl.dn.n))
  const onLeave = () => void fl.w.delete(wm)
  const s = await fl.join(a.sig, () => ({ kind: 'aborted' as const }), onLeave)
  if (s.kind !== 'ok') {
    const keep = s.kind === 'aborted' || leader || s.outcome !== 'network-dispatched'
    return keep ? s : { ...s, outcome: 'coalesced' }
  }
  const out: Out =
    s.outcome === 'fresh-http-denial' ? s.outcome : leader ? 'network-dispatched' : 'coalesced'
  return { ...s, outcome: out }
}
const decHttp = (g: number) => void (g === gen && (outHttp = Math.max(0, outHttp - 1)))
export { getClaudeUsageHostDenialSeq } from './claude-usage-holds'
export const clearClaudeUsageAdmissionForTests = () => {
  void (slots.clear(), live.clear(), pendingCreds.clear())
  void ((fid = outCreds = outHttp = 0), (gen += 1), H.resetClaudeUsageHolds())
}
