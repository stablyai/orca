import type {
  ClaudeResetGrantsState,
  ProviderRateLimits
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeOAuthCredentialReadResult } from './claude-oauth-credentials'
import { OAuthUsageError } from './claude-oauth-usage-error'
import * as H from './claude-usage-holds'

type ReadMap = { base: ProviderRateLimits; grant: ClaudeResetGrantsState | null }
type ReadEp = keyof ReadMap
type Cached<T> = { tokenDigest: string; epoch: number; settledAt: number; value: T }
type Flight<T> = {
  tokenDigest: string
  controller: AbortController
  waiters: number
  promise: Promise<AdmittedReadResult<T>>
}
type EpSlot<T> = { cached: Cached<T> | null; flight: Flight<T> | null }
type HomeSlot = {
  cacheEpoch: number
  latestDigest: string | null
  ep: { [K in ReadEp]: EpSlot<ReadMap[K]> }
}
type DispatchRes<E extends ReadEp> =
  | { kind: 'aborted' }
  | { kind: 'ok'; value: ReadMap[E]; cacheable: boolean }
type AdmitArgs<E extends ReadEp> = {
  endpoint: E
  homeKey: string
  tokenDigest: string
  explicit: boolean
  requestedAt?: number
  signal?: AbortSignal
  dispatch: (s: AbortSignal, h: ClaudeDispatchHooks) => Promise<DispatchRes<E>>
}

export type ClaudeDispatchHooks = {
  onBeforeDispatch: () => void
  onHttpErrorResponse: (response: Response) => (error: OAuthUsageError) => void
}
type Outcome = H.ClaudeUsageAdmissionOutcome
export type AdmittedReadResult<T> =
  | { kind: 'aborted' }
  | { kind: 'failed'; outcome: Outcome; error: unknown; retryAtMs?: number }
  | { kind: 'ok'; outcome: Outcome; value: T; newlyDispatched: boolean; denied: boolean }
export type ClaudeResetPostSnapshot = ReturnType<typeof invalidateClaudeUsageCacheForReset>

const slots = new Map<string, HomeSlot>()
const pendingCreds = new Map<string, Promise<ClaudeOAuthCredentialReadResult>>()
const mkEp = (): HomeSlot['ep'] => ({
  base: { cached: null, flight: null },
  grant: { cached: null, flight: null }
})

function getSlot(key: string, now: number): HomeSlot | null {
  if (slots.has(key)) {
    return slots.get(key)!
  }
  if (slots.size >= H.MAX_HOME_SLOTS) {
    let idle: string | undefined
    for (const [k, v] of slots) {
      const { base, grant } = v.ep
      if (!base.flight && !grant.flight) {
        idle ??= k
        const expired = (c: Cached<unknown> | null) =>
          !c || now - c.settledAt >= H.CACHE_RETENTION_MS
        if (expired(base.cached) && expired(grant.cached)) {
          slots.delete(k)
        }
      }
    }
    if (slots.size >= H.MAX_HOME_SLOTS && (!idle || !slots.delete(idle))) {
      return null
    }
  }
  const s: HomeSlot = { cacheEpoch: 0, latestDigest: null, ep: mkEp() }
  slots.set(key, s)
  return s
}

const raceAbort = <T>(p: Promise<T>, sig: AbortSignal | undefined, onAbort: () => T): Promise<T> =>
  !sig
    ? p
    : sig.aborted
      ? Promise.resolve(onAbort())
      : new Promise((resolve, reject) => {
          const ab = () => resolve(onAbort())
          sig.addEventListener('abort', ab, { once: true })
          p.then(
            (v) => (sig.removeEventListener('abort', ab), resolve(v)),
            (e) => (sig.removeEventListener('abort', ab), reject(e))
          )
        })

export function readClaudeCredentialsShared(
  key: string,
  read: () => Promise<ClaudeOAuthCredentialReadResult>,
  signal?: AbortSignal
): Promise<ClaudeOAuthCredentialReadResult | null> {
  if (signal?.aborted) {
    return Promise.resolve(null)
  }
  let p = pendingCreds.get(key)
  if (!p) {
    const c = read().finally(() => void (pendingCreds.get(key) === c && pendingCreds.delete(key)))
    pendingCreds.set(key, (p = c))
  }
  return raceAbort(p, signal, () => null)
}

async function runFlight<E extends ReadEp>(
  args: AdmitArgs<E>,
  slot: HomeSlot | null,
  ep: EpSlot<ReadMap[E]> | null,
  epoch: number,
  sig: AbortSignal
): Promise<AdmittedReadResult<ReadMap[E]>> {
  const { homeKey: k, tokenDigest: d, endpoint: e, explicit } = args
  let sync: { retryAtMs?: number; enrich: (m: string) => void } | null = null
  try {
    const res = await args.dispatch(sig, {
      onBeforeDispatch: () => {
        const h = H.checkClaudeEndpointHold(k, d, e, explicit)
        if (h) {
          const { message, status } = h.error
          throw new H.ClaudeAdmissionHeldError(message, status, h.outcome, h.retryAtMs)
        }
      },
      onHttpErrorResponse: (r) => {
        sync = H.recordClaudeHttpDenialSync(k, d, e, r.status, r.headers.get('retry-after'))
        return (err) => sync?.enrich(err.message)
      }
    })
    if (res.kind === 'aborted') {
      return res
    }
    if (res.cacheable) {
      H.clearClaudeBadRequestHold(k, e, d)
      const ok = slot && ep && slot.cacheEpoch === epoch
      if (ok && (!slot.latestDigest || slot.latestDigest === d)) {
        ep.cached = { tokenDigest: d, epoch, settledAt: Date.now(), value: res.value }
      }
    }
    const outcome = sync ? 'fresh-http-denial' : 'network-dispatched'
    return { kind: 'ok', outcome, value: res.value, newlyDispatched: true, denied: sync !== null }
  } catch (err) {
    if (err instanceof H.ClaudeAdmissionHeldError) {
      return { kind: 'failed', outcome: err.admissionOutcome, error: err, retryAtMs: err.retryAtMs }
    }
    if (!sync && err instanceof OAuthUsageError) {
      sync = H.recordClaudeHttpDenialSync(k, d, e, err.status, err.retryAfterMs, err.message)
    }
    const outcome = sync ? 'fresh-http-denial' : 'network-dispatched'
    return { kind: 'failed', outcome, error: err, retryAtMs: sync?.retryAtMs }
  }
}

export async function admitClaudeRead<E extends ReadEp>(
  args: AdmitArgs<E>
): Promise<AdmittedReadResult<ReadMap[E]>> {
  if (args.signal?.aborted) {
    return { kind: 'aborted' }
  }
  const { homeKey: k, tokenDigest: d, endpoint: e, explicit } = args
  const now = Date.now()
  const held = H.checkClaudeEndpointHold(k, d, e, explicit, now)
  if (held) {
    return { kind: 'failed', ...held }
  }
  const slot = getSlot(k, now)
  const ep = slot ? slot.ep[e] : null
  const c = ep?.cached
  const okAge = c && now >= c.settledAt && now - c.settledAt < H.CACHE_RETENTION_MS
  const okReq = c && Math.min(now, args.requestedAt ?? now) - c.settledAt < H.REUSE_WINDOW_MS
  if (slot && okAge && okReq && c.tokenDigest === d && c.epoch === slot.cacheEpoch) {
    return {
      kind: 'ok',
      outcome: 'cache-hit',
      value: c.value,
      newlyDispatched: false,
      denied: false
    }
  }
  const existing = ep?.flight?.tokenDigest === d ? ep.flight : null
  const isLeader = !existing
  let flight = existing
  if (!flight) {
    const controller = new AbortController()
    const epoch = slot?.cacheEpoch ?? 0
    if (slot && e === 'base') {
      slot.latestDigest = d
    }
    const f: Flight<ReadMap[E]> = {
      tokenDigest: d,
      controller,
      waiters: 0,
      promise: runFlight(args, slot, ep, epoch, controller.signal).finally(
        () => void (ep?.flight === f && (ep.flight = null))
      )
    }
    if (ep) {
      ep.flight = f
    }
    flight = f
  }
  flight.waiters += 1
  let detached = false
  const detach = () => !detached && ((detached = true), (flight.waiters -= 1))
  const s = await raceAbort(
    flight.promise.then((r) => (detach(), r)),
    args.signal,
    () => (
      detach(),
      flight.waiters <= 0 && flight.controller.abort(args.signal?.reason),
      { kind: 'aborted' as const }
    )
  )
  return s.kind === 'aborted'
    ? s
    : s.kind === 'failed'
      ? isLeader || s.outcome !== 'network-dispatched'
        ? s
        : { ...s, outcome: 'coalesced' }
      : {
          ...s,
          outcome: s.denied ? 'fresh-http-denial' : isLeader ? 'network-dispatched' : 'coalesced',
          newlyDispatched: isLeader
        }
}

export function invalidateClaudeUsageCacheForReset(key: string, now = Date.now()) {
  const slot = getSlot(key, now)
  const prevBase: Cached<ProviderRateLimits> | null =
    slot?.ep.base.cached?.epoch === slot?.cacheEpoch ? slot!.ep.base.cached : null
  if (slot) {
    slot.cacheEpoch += 1
    slot.ep = mkEp()
  }
  return { homeKey: key, postEpoch: slot?.cacheEpoch ?? 0, prevBase }
}

export function restoreClaudeBaseCacheAfterRefusedPost(snap: ClaudeResetPostSnapshot): void {
  const slot = snap.prevBase ? slots.get(snap.homeKey) : undefined
  if (slot && slot.cacheEpoch === snap.postEpoch && !slot.ep.base.cached) {
    slot.ep.base.cached = { ...snap.prevBase!, epoch: snap.postEpoch }
  }
}

export function clearClaudeUsageHomeForRemoval(input: H.ClaudeUsageHomeInput): void {
  const key = H.resolveClaudeUsageHomeKey(input)
  const slot = slots.get(key)
  if (!slot || (!slot.ep.base.flight && !slot.ep.grant.flight)) {
    slots.delete(key)
    H.resetClaudeUsageHolds(key)
  }
}

export function clearClaudeUsageAdmissionForTests(): void {
  slots.clear()
  pendingCreds.clear()
  H.resetClaudeUsageHolds()
}
