import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { jsonProperty } from '../../shared/json-stream/json-value-property'
import type { ProviderRelayChannel } from './provider-relay-channel'
import type { RelayedProviderOutput } from './relayed-provider-output'

const EXIT_AFTER_OUTPUT_WAIT_MS = 10_000
const EXIT_SETTLE_WAIT_MS = 1_000

function relayReplyRemoved(reply: unknown, key: 'closed' | 'removedOn'): boolean {
  const value = jsonProperty(reply, key)
  return key === 'closed' ? value === true : typeof value === 'string' && value.length > 0
}

/** Tracks whether the daemon already removed a relay so exit detaches only retained ones. */
export class RelayedProviderExitCleanup {
  private removed = false
  private closing: Promise<void> | null = null

  constructor(
    private readonly channel: ProviderRelayChannel,
    private readonly relayId: string
  ) {}

  ack<T>(pending: Promise<T>): Promise<T> {
    return pending.then((reply) => {
      this.removed ||= relayReplyRemoved(reply, 'removedOn')
      return reply
    })
  }

  close(grace?: 'brief'): Promise<void> {
    const closing = this.channel
      .close(this.relayId, grace)
      .then((reply) => {
        this.removed ||= relayReplyRemoved(reply, 'closed')
      })
      .catch(() => {})
    const prev = this.closing
    this.closing = prev ? Promise.all([prev, closing]).then(() => {}) : closing
    return closing
  }

  async detachIfRetained(): Promise<void> {
    while (this.closing) {
      const pending = this.closing
      await pending.catch(() => {})
      if (this.closing === pending) {
        this.closing = null
      }
    }
    if (!this.removed && !this.channel.isBound?.(this.relayId)) {
      await this.channel.detach?.(this.relayId)?.catch(() => {})
    }
  }
  finish(
    output: RelayedProviderOutput,
    unbind: () => void,
    notify: (event: 'exit' | 'close') => void,
    lost: boolean
  ): void {
    finishRelayedProviderExit(output, unbind, notify, lost ? undefined : this)
  }
}

/** Give the reader time to take the tail before the chat hears the exit. */
export function finishRelayedProviderExit(
  output: RelayedProviderOutput,
  unbind: () => void,
  notify: (event: 'exit' | 'close') => void,
  cleanup?: RelayedProviderExitCleanup
): void {
  const taken = output.allTaken(EXIT_AFTER_OUTPUT_WAIT_MS)
  const settled = taken.then(() =>
    output
      .settle('exit')
      .finally(unbind)
      .finally(() => cleanup?.detachIfRetained())
  )
  void taken.then(() =>
    withTimeout(settled, EXIT_SETTLE_WAIT_MS, undefined).then(() =>
      setImmediate(() => {
        notify('exit')
        setImmediate(() => notify('close'))
      })
    )
  )
}
