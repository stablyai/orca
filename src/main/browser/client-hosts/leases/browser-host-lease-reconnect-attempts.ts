import type { PairedRuntimeBrowserHostLeaseOptions } from './paired-runtime-browser-host-lease-options'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import {
  type BrowserHostReconnectDelay,
  nextBrowserHostReconnectDelay
} from './browser-host-lease-reconnect-delay'
import { toError } from '#shared/errors/to-error'

export async function reconnectBrowserHostLeaseUntil(options: {
  availability?: NonNullable<PairedRuntimeBrowserHostLeaseOptions['subscribe']>['availability']
  deadline: number
  delay: BrowserHostReconnectDelay
  retryDelayMs: number
  browserHostClientId: string
  timeoutMs: number
  isClosed(): boolean
  attach(timeoutMs: number): Promise<void>
  canReconnect(error: Error): boolean
}): Promise<void> {
  let lastError: Error | null = null
  let attempt = 0
  while (!options.isClosed()) {
    const beforeDelay = options.deadline - Date.now()
    if (beforeDelay <= 0) {
      break
    }
    const { availability, delay } = options
    const stop = availability?.watch(() => delay.release())
    try {
      await delay.wait(
        availability && !availability.ready()
          ? beforeDelay
          : nextBrowserHostReconnectDelay({
              baseDelayMs: options.retryDelayMs,
              attempt,
              remainingMs: beforeDelay,
              browserHostClientId: options.browserHostClientId
            })
      )
    } finally {
      stop?.()
    }
    attempt += 1
    if (options.isClosed()) {
      return
    }
    if (availability && !availability.ready()) {
      continue
    }
    const remaining = options.deadline - Date.now()
    if (remaining <= 0) {
      break
    }
    try {
      await options.attach(Math.min(options.timeoutMs, remaining))
      return
    } catch (error) {
      lastError = toError(error)
      if (!options.canReconnect(lastError)) {
        throw lastError
      }
    }
  }
  throw new RemoteRuntimeClientError(
    'runtime_timeout',
    lastError
      ? `Browser host lease reconnect grace expired: ${lastError.message}`
      : 'Browser host lease reconnect grace expired.'
  )
}
