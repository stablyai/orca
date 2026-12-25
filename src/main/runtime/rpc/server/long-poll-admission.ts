import {
  AGENT_WAIT_LONG_POLL_CAP,
  ASK_LONG_POLL_SHARE,
  BROWSER_HOST_LONG_POLL_SHARE,
  SPECIALIZED_LONG_POLL_SHARE,
  type RuntimeLongPollClass
} from './runtime-rpc-long-poll'

/** Counts long-running dispatches, separately from socket maxConnections. */
export class LongPollAdmission {
  private readonly askCap: number
  private readonly browserHostCap: number
  private readonly browserHostCapPerDevice: number
  private readonly specializedCap: number
  private active = 0
  private agentWaits = 0
  // Asks and browser hosts are subsets of `active`.
  private asks = 0
  private browserHosts = 0
  private readonly browserHostsByDevice = new Map<string, number>()

  constructor(private readonly cap: number) {
    // Derive reservations from any caller-selected cap; do not make them independently configurable.
    this.askCap = Math.max(1, Math.floor(cap * ASK_LONG_POLL_SHARE))
    this.browserHostCap = Math.max(1, Math.floor(cap * BROWSER_HOST_LONG_POLL_SHARE))
    this.browserHostCapPerDevice = Math.max(1, Math.floor(this.browserHostCap / 2))
    this.specializedCap = Math.max(1, Math.floor(cap * SPECIALIZED_LONG_POLL_SHARE))
  }

  // Share total/ask fences across transports: preserve short-RPC slots and reserve wait/check capacity from slow asks.
  admit(longPoll: RuntimeLongPollClass | null, pairedDeviceId?: string): string | null {
    if (!longPoll) {
      return null
    }
    if (longPoll === 'agent-wait') {
      if (this.agentWaits >= AGENT_WAIT_LONG_POLL_CAP) {
        return 'agent.wait capacity reached; retry with backoff'
      }
      this.agentWaits += 1
      return null
    }
    if (this.active >= this.cap) {
      return 'long-poll capacity reached; retry with backoff'
    }
    if (
      (longPoll === 'ask' || longPoll === 'browser-host') &&
      this.asks + this.browserHosts >= this.specializedCap
    ) {
      return longPoll === 'ask'
        ? 'orchestration.ask capacity reached; retry with backoff'
        : 'browser-host capacity reached; retry with backoff'
    }
    if (longPoll === 'ask' && this.asks >= this.askCap) {
      return 'orchestration.ask capacity reached; retry with backoff'
    }
    if (
      longPoll === 'browser-host' &&
      (this.browserHosts >= this.browserHostCap ||
        (pairedDeviceId !== undefined &&
          (this.browserHostsByDevice.get(pairedDeviceId) ?? 0) >= this.browserHostCapPerDevice))
    ) {
      return 'browser-host capacity reached; retry with backoff'
    }
    this.active += 1
    if (longPoll === 'ask') {
      this.asks += 1
    } else if (longPoll === 'browser-host') {
      this.browserHosts += 1
      if (pairedDeviceId !== undefined) {
        this.browserHostsByDevice.set(
          pairedDeviceId,
          (this.browserHostsByDevice.get(pairedDeviceId) ?? 0) + 1
        )
      }
    }
    return null
  }

  release(longPoll: RuntimeLongPollClass | null, pairedDeviceId?: string): void {
    if (!longPoll) {
      return
    }
    if (longPoll === 'agent-wait') {
      this.agentWaits = Math.max(0, this.agentWaits - 1)
      return
    }
    this.active = Math.max(0, this.active - 1)
    if (longPoll === 'ask') {
      this.asks = Math.max(0, this.asks - 1)
    } else if (longPoll === 'browser-host') {
      this.browserHosts = Math.max(0, this.browserHosts - 1)
      if (pairedDeviceId !== undefined) {
        const remaining = (this.browserHostsByDevice.get(pairedDeviceId) ?? 1) - 1
        if (remaining > 0) {
          this.browserHostsByDevice.set(pairedDeviceId, remaining)
        } else {
          this.browserHostsByDevice.delete(pairedDeviceId)
        }
      }
    }
  }
}
