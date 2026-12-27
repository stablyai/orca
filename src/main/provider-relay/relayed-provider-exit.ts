import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { jsonProperty } from '../../shared/json-stream/json-value-property'
import { readProviderRelayErrorCode } from '../daemon/protocol/provider-relay-error'
import type { ProviderRelayChannel } from './provider-relay-channel'
import type { RelayedProviderOutput } from './relayed-provider-output'

const EXIT_AFTER_OUTPUT_WAIT_MS = 10_000
const EXIT_SETTLE_WAIT_MS = 1_000

function relayCloseConfirmed(reply: unknown): boolean | null {
  if (typeof reply === 'boolean') {
    return reply
  }
  const value = jsonProperty(reply, 'closed')
  return typeof value === 'boolean' ? value : null
}

function relayAckRemoved(reply: unknown): boolean {
  const value = jsonProperty(reply, 'removedOn')
  return typeof value === 'string' && value.length > 0
}

/** Tracks whether the daemon already removed a relay so exit detaches only retained ones. */
export class RelayedProviderExitCleanup {
  private removed = false
  private closeUnproven = false
  private exitConfirmed = false
  private readonly ownerInstance: string | null
  private closing: Promise<void> | null = null

  constructor(
    private readonly channel: ProviderRelayChannel,
    private readonly relayId: string
  ) {
    this.ownerInstance = channel.daemonInstance
  }

  get isRemoved(): boolean {
    return this.removed
  }

  get isCloseUnproven(): boolean {
    return this.closeUnproven
  }

  /** The daemon that owned the agent said it is gone, whether or not its `relayExit` arrives. */
  get isExitConfirmed(): boolean {
    return this.exitConfirmed
  }

  ack<T>(pending: Promise<T>): Promise<T> {
    return pending.then((reply) => {
      if (relayAckRemoved(reply)) {
        this.removed = true
        this.closeUnproven = false
      }
      return reply
    })
  }

  close(grace?: 'brief'): Promise<void> {
    const closing = this.channel
      .close(this.relayId, grace)
      .then((reply) => {
        const confirmed = relayCloseConfirmed(reply)
        if (confirmed === true) {
          this.exitConfirmed = true
          this.removed = true
          this.closeUnproven = false
        } else if (confirmed === false && !this.removed) {
          this.closeUnproven = true
        }
      })
      .catch((error: unknown) => {
        if (readProviderRelayErrorCode(error) === 'relay_not_found') {
          // Another daemon never had this relay, so only its owner proves its end.
          this.exitConfirmed ||=
            this.ownerInstance !== null && this.channel.daemonInstance === this.ownerInstance
          this.removed = true
          this.closeUnproven = false
        } else if (!this.removed) {
          this.closeUnproven = true
        }
      })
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
