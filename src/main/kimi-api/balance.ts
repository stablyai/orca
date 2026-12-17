import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { canPollKimi, type KimiBalance } from '../../shared/agent-usage/kimi-api'
import { readFetchResponseJsonWithinLimit } from '../../shared/network/fetch-response-body'
import type { MainHttpClient } from '../network/http-client'
import { createRetryDeadlines } from './retry-deadlines'
import { parseUsageRetryAfterMs } from '../rate-limits/providers/usage-retry-after'

const responseSchema = lazyZodSchema(() =>
  z.object({
    code: z.literal(0),
    status: z.literal(true),
    data: z.object({
      available_balance: z.number().finite().nonnegative(),
      cash_balance: z.number().finite(),
      voucher_balance: z.number().finite().nonnegative()
    })
  })
)

/** Preserve the server's available amount. Negative cash cannot offset vouchers. */
export function parseBalance(payload: unknown): KimiBalance['entry'] {
  const result = responseSchema.safeParse(payload)
  if (!result.success) {
    return null
  }
  const {
    available_balance: total,
    cash_balance: toppedUp,
    voucher_balance: granted
  } = result.data.data
  if (toppedUp < 0 && Math.abs(total - granted) > Number.EPSILON * Math.max(1, total, granted)) {
    return null
  }
  return { currencyCode: 'CNY', total, toppedUp, granted }
}

type Vault = {
  read(): Promise<{ key: string; automatic: boolean } | null>
  replace(key: string | null, automatic?: boolean): Promise<void>
}
const empty: KimiBalance = {
  configured: false,
  automatic: false,
  preferenceRevision: 0,
  pendingAutomatic: null,
  entry: null,
  updatedAt: null,
  retryAt: null,
  error: null
}
const pollMs = 15 * 60_000

async function request(
  client: MainHttpClient,
  key: string,
  signal: AbortSignal
): Promise<Pick<KimiBalance, 'error' | 'entry' | 'retryAt'>> {
  const failure = (error: KimiBalance['error'], retryAt: number | null = null) => ({
    error,
    entry: null,
    retryAt
  })
  try {
    const response = await client.fetch('https://api.moonshot.cn/v1/users/me/balance', {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal
    })
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      if (response.status === 401) {
        return failure('unauthorized')
      }
      if (response.status === 403) {
        return failure('forbidden')
      }
      if (response.status === 429) {
        return failure(
          'limited',
          Date.now() + (parseUsageRetryAfterMs(response.headers.get('retry-after')) ?? 60_000)
        )
      }
      return failure('service')
    }
    try {
      const entry = parseBalance(await readFetchResponseJsonWithinLimit<unknown>(response, 32_768))
      return entry ? { entry, error: null, retryAt: null } : failure('invalid')
    } catch {
      return failure(signal.aborted ? 'network' : 'invalid')
    }
  } catch {
    return failure('network')
  }
}

/** Serialize credential changes, but never block clear or replace on the network. */
export function createBalanceService(vault: Vault, client: MainHttpClient, invalidate: () => void) {
  let state = empty
  let identity: string | null = null
  let pending:
    | { controller: AbortController; result: Promise<KimiBalance>; denied: boolean }
    | undefined
  const limits = createRetryDeadlines()
  let lastAttempt: number | null = null
  let failedChange: { requested: string | null } | undefined
  let queue = Promise.resolve()
  function ordered<T>(run: () => Promise<T>): Promise<T> {
    const next = queue.then(run)
    queue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  function keyChangeError(value: KimiBalance): KimiBalance['keyChangeError'] {
    if (!failedChange) {
      return undefined
    }
    if (value.error === 'storage') {
      return 'unknown'
    }
    if (!identity) {
      return 'absent'
    }
    return identity === failedChange.requested ? 'unconfirmed' : 'different'
  }
  function publish(value: KimiBalance) {
    state = limits.apply(identity, { ...value, keyChangeError: keyChangeError(value) })
    invalidate()
    return state
  }
  function publishPreference(value: KimiBalance) {
    return publish({ ...value, preferenceRevision: state.preferenceRevision + 1 })
  }
  function reset(next: string | null, automatic = false, pendingAutomatic: boolean | null = null) {
    pending?.controller.abort()
    pending = undefined
    if (identity !== next) {
      lastAttempt = null
    }
    identity = next
    return publishPreference({
      ...empty,
      configured: next !== null,
      automatic,
      pendingAutomatic
    })
  }
  function storageFailed() {
    // A failed read can cancel a rejection that is already waiting in the queue.
    const pause = pending?.denied && (state.automatic || state.pendingAutomatic !== null)
    pending?.controller.abort()
    pending = undefined
    return publishPreference({
      ...empty,
      error: 'storage',
      pendingAutomatic: pause ? false : state.pendingAutomatic
    })
  }
  async function currentKey() {
    try {
      const stored = await vault.read()
      const key = stored?.key ?? null
      const next = key ? createHash('sha256').update(key).digest('hex') : null
      if (identity !== next || state.error === 'storage') {
        reset(next, stored?.automatic, next === identity ? state.pendingAutomatic : null)
      } else if (stored && stored.automatic !== state.automatic) {
        publishPreference({ ...state, automatic: stored.automatic })
      }
      return key
    } catch {
      if (state.error !== 'storage') {
        storageFailed()
      }
      return null
    }
  }
  async function saveAutomatic(key: string, enabled: boolean, snapshot = state) {
    try {
      await vault.replace(key, enabled)
    } catch {
      // The rename may have succeeded before directory sync failed.
      publishPreference({ ...snapshot, pendingAutomatic: enabled })
      await currentKey()
      return false
    }
    if (failedChange?.requested === identity) {
      failedChange = undefined
    }
    publishPreference({ ...snapshot, automatic: enabled, pendingAutomatic: null })
    return true
  }
  function refresh(...[manual, revision]: [false] | [true, number]) {
    return ordered(async () => {
      const previous = identity
      const stale = manual && revision !== state.preferenceRevision
      const key = await currentKey()
      const requestedIdentity = identity
      if (pending && !stale) {
        return pending
      }
      const now = Date.now()
      if (
        !key ||
        !requestedIdentity ||
        stale ||
        (manual && previous !== requestedIdentity && (previous !== null || failedChange)) ||
        limits.active(requestedIdentity) !== null ||
        (!manual && (!canPollKimi(state) || (lastAttempt !== null && now - lastAttempt < pollMs)))
      ) {
        return { result: Promise.resolve(limits.apply(identity, state)) }
      }
      lastAttempt = now
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
      const result = request(client, key, signal).then((response) => {
        // A refresh may already be queued behind a slow replacement. Block it on receipt.
        if (response.retryAt) {
          limits.record(requestedIdentity, response.retryAt)
        }
        const denied = response.error === 'unauthorized' || response.error === 'forbidden'
        if (denied && pending?.controller === controller) {
          pending.denied = true
        }
        return ordered(async () => {
          if (controller.signal.aborted) {
            if (response.retryAt && identity === requestedIdentity && state.configured) {
              return publish(state)
            }
            return state
          }
          // Detect a second process changing the file while the request was in flight.
          const current = await currentKey()
          if (controller.signal.aborted) {
            return state
          }
          pending = undefined
          if (denied) {
            const rejected = {
              ...empty,
              configured: true,
              automatic: state.automatic,
              error: response.error
            }
            if (current && (state.automatic || state.pendingAutomatic !== null)) {
              await saveAutomatic(current, false, rejected)
              return state
            }
            return publishPreference(rejected)
          }
          if (response.error) {
            return publish({ ...state, error: response.error, retryAt: response.retryAt })
          }
          return publish({ ...state, ...response, updatedAt: Date.now() })
        })
      })
      pending = { controller, result, denied: false }
      return pending
    }).then((task) => task.result)
  }
  return {
    read: (mode?: 'snapshot') =>
      ordered(async () => {
        if (mode !== 'snapshot') {
          await currentKey()
        }
        return state
      }),
    refresh,
    automatic: (enabled: boolean, revision: number) =>
      ordered(async () => {
        const key = await currentKey()
        if (!key || revision !== state.preferenceRevision) {
          throw new Error('Auto-refresh preference is out of date')
        }
        if (enabled && (state.error === 'unauthorized' || state.error === 'forbidden')) {
          return state
        }
        if (state.automatic === enabled && state.pendingAutomatic === null) {
          // Hiding an already-off meter also invalidates older enable actions.
          return enabled ? state : publishPreference(state)
        }
        if (!(await saveAutomatic(key, enabled))) {
          throw new Error('Secure storage failed')
        }
        return state
      }),
    replace: (key: string | null) =>
      ordered(async () => {
        if (key !== null && (typeof key !== 'string' || !/^[!-~]{1,4096}$/.test(key.trim()))) {
          throw new Error('Invalid API key')
        }
        const requested = key ? createHash('sha256').update(key.trim()).digest('hex') : null
        try {
          await vault.replace(key?.trim() ?? null)
        } catch {
          // A failed directory sync can leave the new key readable. Never return the key itself.
          failedChange = { requested }
          storageFailed()
          await currentKey()
          return state
        }
        failedChange = undefined
        return reset(requested)
      })
  }
}
