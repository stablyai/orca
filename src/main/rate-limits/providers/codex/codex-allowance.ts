import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { CodexRateLimitWindowsSnapshot } from './codex-rate-limit-window-classification'
import type { RpcRateLimitsResponse } from './codex-rpc-rate-limit-mapper'
import type { readCodexRefillIdentity } from '../../../codex/structured/launch/codex-refill-login'
import { allowanceBackoffs } from './codex-allowance-backoff'

export type Owner = NonNullable<Awaited<ReturnType<typeof readCodexRefillIdentity>>>
type Request = { owner: Owner; order: number; startedAt: number }
type Pool = {
  order: number
  refusedAt: number
  lastRead: number
  trial?: string
  progressed?: boolean
}
type Evidence = {
  request: Request
  allowed: boolean | undefined
  windows: number[]
  reading: ProviderRateLimits
}

// The display can combine old windows or supplement them with HTTP. Authority belongs to one RPC.
const evidence = new WeakMap<object, Evidence>()
const pools = new Map<string, Pool>()
let sequence = 0
function pool(login: string) {
  let current = pools.get(login)
  if (!current) {
    current = { order: 0, refusedAt: 0, lastRead: 0 }
    pools.set(login, current)
  }
  return current
}

export function startAllowanceRead(owner?: Owner) {
  if (!owner) {
    return
  }
  const startedAt = Date.now()
  const order = ++sequence
  Object.assign(pool(owner.login), { order, lastRead: startedAt })
  return { owner, startedAt, order }
}

export function mayReadAllowance(owner: { login: string; subject: string }, now: number) {
  return (
    now >= allowanceBackoffs().read(owner.subject) && now - pool(owner.login).lastRead >= 300_000
  )
}

export function noteCodexRefusal(login: string, at: number, request?: Request) {
  const state = pool(login)
  if (request && state.order !== request.order) {
    return
  }
  state.order = ++sequence
  state.refusedAt = Math.max(state.refusedAt, at)
  delete state.trial
  delete state.progressed
}

export function holdAllowance(owner: Owner, until: number) {
  noteCodexRefusal(owner.login, Date.now())
  return allowanceBackoffs().extend(owner.subject, until)
}

export type Bucket = CodexRateLimitWindowsSnapshot & {
  limitId?: unknown
  rateLimitReachedType?: unknown
  allowed?: unknown
  limitReached?: unknown
}
function windowsOf(bucket: Bucket | null | undefined, now: number) {
  if (
    !bucket ||
    bucket.limitId !== 'codex' ||
    bucket.rateLimitReachedType != null ||
    (bucket.allowed != null && bucket.allowed !== true) ||
    (bucket.limitReached != null && bucket.limitReached !== false) ||
    bucket.individualLimit != null
  ) {
    return
  }
  const minutes: number[] = []
  for (const raw of [bucket.primary, bucket.secondary]) {
    if (raw == null) {
      continue
    }
    const duration = raw.windowDurationMins
    if (
      (duration !== 300 && duration !== 10080) ||
      minutes.includes(duration) ||
      typeof raw.usedPercent !== 'number' ||
      !Number.isFinite(raw.usedPercent) ||
      raw.usedPercent < 0 ||
      raw.usedPercent >= 100 ||
      (raw.resetsAt != null &&
        (typeof raw.resetsAt !== 'number' ||
          !Number.isSafeInteger(raw.resetsAt) ||
          raw.resetsAt * 1000 <= now))
    ) {
      return
    }
    minutes.push(duration)
  }
  return minutes.length ? minutes : undefined
}

export function observeAllowance(
  request: Request,
  result: RpcRateLimitsResponse,
  reading: ProviderRateLimits
) {
  const { owner, order } = request
  if (
    pool(owner.login).order !== order ||
    typeof result?.accountId !== 'string' ||
    createHash('sha256')
      .update(JSON.stringify([result.accountId]))
      .digest('hex') !== owner.account
  ) {
    return
  }
  const allowed =
    typeof result.ordinaryUsageAllowed === 'boolean' ? result.ordinaryUsageAllowed : undefined
  const windows = windowsOf(result.rateLimits, reading.updatedAt)
  const byId = result.rateLimitsByLimitId
  if (
    byId != null &&
    (typeof byId !== 'object' ||
      Array.isArray(byId) ||
      Object.keys(byId).some((id) => id !== 'codex') ||
      ('codex' in byId && !isDeepStrictEqual(byId.codex, result.rateLimits)))
  ) {
    return
  }
  if (!windows || allowed === false) {
    if (result.rateLimits?.limitId === 'codex') {
      noteCodexRefusal(owner.login, reading.updatedAt, request)
    }
    return
  }
  const window = reading.session ?? reading.weekly
  if (window) {
    evidence.set(window, { request, allowed, windows, reading })
  }
}

export function currentAllowance(
  reading: ProviderRateLimits | null | undefined,
  login: string,
  id: string,
  after: number,
  minutes: number[],
  now: number
) {
  const key = reading?.session ?? reading?.weekly
  const proof = key && evidence.get(key)
  if (
    !reading ||
    reading.status !== 'ok' ||
    reading.error ||
    reading.provider !== 'codex' ||
    reading.usageMetadata?.readingAccount?.accountId !== id ||
    reading.usageMetadata.source === 'live-session' ||
    (reading.usageMetadata.retryAtMs ?? 0) > now ||
    !proof ||
    proof.allowed !== true ||
    proof.reading.updatedAt !== reading.updatedAt ||
    proof.reading.session !== reading.session ||
    proof.reading.weekly !== reading.weekly ||
    reading.monthly ||
    !minutes.every((m) => proof.windows.includes(m))
  ) {
    return
  }
  const { owner, startedAt, order } = proof.request
  const state = pool(login)
  const until = allowanceBackoffs().read(owner.subject)
  if (
    owner.login !== login ||
    state.order !== order ||
    startedAt <= Math.max(after, state.refusedAt) ||
    startedAt < until ||
    startedAt > reading.updatedAt ||
    reading.updatedAt > now ||
    now - startedAt >= 300_000 ||
    [reading.session, reading.weekly].some(
      (w) => w && (w.usedPercent >= 100 || (w.resetsAt != null && w.resetsAt <= now))
    )
  ) {
    return
  }
  return proof.request
}

export function canTryAllowance(login: string, messageId?: string) {
  const { trial, progressed } = pool(login)
  return !trial || progressed || trial === messageId
}
export function releaseRefusedTrial(login: string, id: string) {
  const state = pool(login)
  if (state.trial === id && !state.progressed) {
    delete state.trial
  }
}
export function reserveAllowance(login: string, messageId: string) {
  const state = pool(login)
  if (!state.progressed && !state.trial) {
    state.trial = messageId
  }
  return () => releaseRefusedTrial(login, messageId)
}

export function noteAllowanceProgress(messageId: string) {
  for (const state of pools.values()) {
    if (state.trial === messageId) {
      state.progressed = true
    }
  }
}

export const canBatchAllowance = (login: string) => pool(login).progressed === true
