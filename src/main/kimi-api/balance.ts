import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { KimiBalance } from '../../shared/agent-usage/kimi-api'
import { readFetchResponseJsonWithinLimit } from '../../shared/network/fetch-response-body'
import type { MainHttpClient } from '../network/http-client'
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
      await response.body?.cancel().catch(() => undefined)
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
  let pending: { controller: AbortController; result: Promise<KimiBalance> } | undefined
  let lastAttempt = 0
  let queue = Promise.resolve()
  function ordered<T>(run: () => Promise<T>): Promise<T> {
    const next = queue.then(run)
    queue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  function publish(value: KimiBalance) {
    state = value
    invalidate()
    return state
  }
  function reset(next: string | null, error: KimiBalance['error'] = null, automatic = false) {
    pending?.controller.abort()
    pending = undefined
    identity = next
    lastAttempt = 0
    return publish({ ...empty, configured: next !== null, error, automatic })
  }
  async function currentKey() {
    try {
      const stored = await vault.read()
      const key = stored?.key ?? null
      const next = key ? createHash('sha256').update(key).digest('hex') : null
      if (identity !== next || (state.error === 'storage' && !state.configured)) {
        reset(next, null, stored?.automatic)
      }
      return key
    } catch {
      if (state.error !== 'storage') {
        reset(null, 'storage')
      }
      return null
    }
  }
  function refresh(manual: boolean) {
    return ordered(async () => {
      const key = await currentKey()
      const now = Date.now()
      if (
        !key ||
        (state.retryAt && now < state.retryAt) ||
        (!manual && (!state.automatic || (lastAttempt && now - lastAttempt < pollMs)))
      ) {
        return { result: Promise.resolve(state) }
      }
      if (pending) {
        return pending
      }
      lastAttempt = now
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
      const result = request(client, key, signal).then((response) =>
        ordered(async () => {
          if (controller.signal.aborted) {
            return state
          }
          // Detect a second process changing the file while the request was in flight.
          const current = await currentKey()
          if (controller.signal.aborted) {
            return state
          }
          pending = undefined
          if (response.error === 'unauthorized' || response.error === 'forbidden') {
            if (current && state.automatic) {
              try {
                await vault.replace(current, false)
              } catch {
                return publish({ ...empty, configured: true, error: 'storage' })
              }
            }
            return publish({ ...empty, configured: true, error: response.error })
          }
          if (response.error) {
            return publish({ ...state, error: response.error, retryAt: response.retryAt })
          }
          return publish({ ...state, ...response, updatedAt: Date.now() })
        })
      )
      pending = { controller, result }
      return pending
    }).then((task) => task.result)
  }
  return {
    read: () =>
      ordered(async () => {
        await currentKey()
        return state
      }),
    refresh,
    automatic: (enabled: boolean) =>
      ordered(async () => {
        const key = await currentKey()
        if (
          !key ||
          state.automatic === enabled ||
          state.error === 'unauthorized' ||
          state.error === 'forbidden'
        ) {
          return state
        }
        try {
          await vault.replace(key, enabled)
        } catch {
          throw new Error('Secure storage failed')
        }
        return publish({ ...state, automatic: enabled })
      }),
    replace: (key: string | null) =>
      ordered(async () => {
        if (key !== null && (typeof key !== 'string' || !/^[!-~]{1,4096}$/.test(key.trim()))) {
          throw new Error('Invalid API key')
        }
        try {
          await vault.replace(key?.trim() ?? null)
        } catch {
          reset(null, 'storage')
          throw new Error('Secure storage failed')
        }
        return reset(key ? createHash('sha256').update(key.trim()).digest('hex') : null)
      })
  }
}
