import {
  normalizePluginErrorCode,
  type PluginEnvelope
} from '../../../../shared/plugins/frames/plugin-protocol'
import type { createPluginWorkerEventWindow } from './plugin-worker-event-window'
import { requestError, type PendingCall } from './plugin-worker-requests'

/** What one worker took and has not answered yet: requests, and event deliveries. */
export class PluginWorkerInFlight {
  readonly requests = new Map<number, PendingCall>()
  private readonly idleWaiters: (() => void)[] = []

  constructor(private readonly events: ReturnType<typeof createPluginWorkerEventWindow>) {}

  readonly count = (): number => this.requests.size + this.events.inFlightCount()

  readonly whenIdle = (): Promise<void> =>
    new Promise((resolve) => {
      this.idleWaiters.push(resolve)
      this.onSettled()
    })

  /** To call after anything leaves; wakes the waiters once nothing is left. */
  readonly onSettled = (): void => {
    if (this.count() === 0) {
      for (const resolve of this.idleWaiters.splice(0)) {
        resolve()
      }
    }
  }

  settle(answer: Extract<PluginEnvelope, { kind: 'res' }>): void {
    const entry = this.requests.get(answer.id)
    if (!this.events.settle(answer.id) && entry) {
      clearTimeout(entry.timer)
      this.requests.delete(answer.id)
      if (answer.error) {
        const code = normalizePluginErrorCode(answer.error.code)
        entry.reject(requestError(code, answer.error.message || 'plugin command failed'))
      } else {
        entry.resolve(answer.result)
      }
    }
    this.onSettled()
  }

  rejectAll(reason: string): void {
    for (const [callId, entry] of this.requests) {
      clearTimeout(entry.timer)
      this.requests.delete(callId)
      entry.reject(requestError('unavailable', reason))
    }
    this.events.clear()
    this.onSettled()
  }
}
