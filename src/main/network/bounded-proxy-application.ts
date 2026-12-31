import { abortSignalReason } from '#shared/concurrency/abort-signal-reason'
import { sharedPromiseSettlementWaiters } from '#shared/concurrency/promise-settlement-waiters'
import type { NetworkProxySettings } from '#shared/network/network-proxy'

const PROXY_APPLICATION_RETRY_DELAYS_MS = [0, 100] as const

function waitForRetry(delayMs: number): Promise<void> {
  return delayMs === 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, delayMs))
}

export async function runBoundedProxyApplication<T>(apply: () => Promise<T>): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt <= PROXY_APPLICATION_RETRY_DELAYS_MS.length; attempt += 1) {
    if (attempt > 0) {
      await waitForRetry(PROXY_APPLICATION_RETRY_DELAYS_MS[attempt - 1])
    }
    try {
      return await apply()
    } catch (error) {
      lastError = error
    }
  }
  throw lastError
}

function proxyApplicationError(): Error {
  return new Error('Orca could not apply the saved network proxy. Try again after it reconnects.')
}

/** A settings edit supersedes the previous attempt. Requests sharing a failure join one retry. */
export function createSavedProxyApplication(
  configure: (settings: NetworkProxySettings) => Promise<boolean>
) {
  let current: Promise<boolean> = Promise.resolve(true)
  let saved: NetworkProxySettings | undefined
  let retry: Promise<boolean> | undefined

  function apply({ httpProxyUrl, httpProxyBypassRules }: NetworkProxySettings): Promise<boolean> {
    saved = { httpProxyUrl, httpProxyBypassRules }
    current = configure(saved).catch(() => false)
    return current
  }

  async function wait(signal: AbortSignal, timeoutMs?: number): Promise<void> {
    const deadline = timeoutMs === undefined ? undefined : performance.now() + timeoutMs
    let first = current === retry ? undefined : current
    while (true) {
      const observed = current
      const ready = await sharedPromiseSettlementWaiters(observed).wait({
        signal,
        timeoutMs: deadline === undefined ? undefined : deadline - performance.now(),
        createTimeoutError: proxyApplicationError,
        createAbortError: () => abortSignalReason(signal)
      })
      signal.throwIfAborted()
      if (current !== observed) {
        // A setting edited meanwhile gets its own retry.
        first = current === retry ? undefined : current
        continue
      }
      if (ready) {
        return
      }
      if (observed !== first || !saved) {
        throw proxyApplicationError()
      }
      const attempt = apply(saved)
      retry = attempt
      void attempt.then(() => {
        if (retry === attempt) {
          retry = undefined
        }
      })
    }
  }

  return { apply, wait }
}
