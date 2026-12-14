import {
  waitForPromiseWithSignal,
  throwIfSignalAborted
} from '../../../../shared/concurrency/abort-signal-reason'
import { isSafeTimerDelayMs, MAX_TIMER_DELAY_MS } from '../../../../shared/concurrency/timer-delay'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import { unrefTimer } from '../../../../shared/timers/unref-timer'

/** Queueing and preparation spend the same budget the transport receives before authentication. */
export class RuntimeCallDeadline {
  readonly signal: AbortSignal
  private readonly controller = new AbortController()
  private readonly expiresAt: number
  private readonly expired: RemoteRuntimeClientError
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(timeoutMs: number, method: string, signal?: AbortSignal) {
    if (!isSafeTimerDelayMs(timeoutMs)) {
      throw new RemoteRuntimeClientError(
        'invalid_argument',
        `Runtime request timeout must be an integer between 0 and ${MAX_TIMER_DELAY_MS}ms.`
      )
    }
    this.signal = signal
      ? AbortSignal.any([signal, this.controller.signal])
      : this.controller.signal
    this.expiresAt = performance.now() + timeoutMs
    this.expired = new RemoteRuntimeClientError(
      'runtime_timeout',
      `Timed out before dispatching remote runtime request "${method}".`
    )
    this.resume()
  }

  /** A safe retry after an idle-stop refusal still has to finish preparation within this budget. */
  resume(): void {
    const remaining = this.remaining()
    if (this.timer === null) {
      this.timer = setTimeout(() => this.controller.abort(this.expired), remaining)
      unrefTimer(this.timer)
    }
  }

  wait<T>(work: Promise<T>): Promise<T> {
    return waitForPromiseWithSignal(work, this.signal)
  }

  remaining(): number {
    throwIfSignalAborted(this.signal)
    const remaining = Math.ceil(this.expiresAt - performance.now())
    if (remaining <= 0) {
      this.controller.abort(this.expired)
      throw this.expired
    }
    return remaining
  }

  /** The selected transport now owns the remaining connect budget and its separate reply budget. */
  handOff(): number {
    const remaining = this.remaining()
    this.dispose()
    return remaining
  }

  dispose(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}
