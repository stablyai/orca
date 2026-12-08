import {
  detachProviderRelayForQuit,
  detachProviderRelayToDaemon,
  providerRelayQuitting,
  trackProviderRelayQuitWork
} from './app-provider-relays'
import type { ProviderRelayHandBack } from './provider-relay-detach-policy-for'

/** Shared quit-detach, idle hand-back, and ack-fencing lifecycle for pooled relayed servers. */
export abstract class PooledRelayKeep<L extends { handedOff: boolean }> {
  protected handedOff = false
  protected fenced = false
  protected wakeAck: (() => void) | null = null
  toDaemon = false
  /** Chats whose close here proved their part ended (until one opens here again), by the lease
   *  workload that ended: their run is over though the server runs on for others. */
  readonly endedChats = new Map<string, string>()

  protected abstract leases(): Iterable<L>
  protected abstract isExited(): boolean
  protected abstract chatKey(): string
  protected abstract keepsUnopenedWork(): boolean
  protected abstract readOpenWork(): Promise<Record<string, string[][]> | null>
  protected abstract stop(): Promise<unknown>
  protected abstract unregister(lease: L): void
  protected abstract readonly handBack: ProviderRelayHandBack

  get isHandedOff(): boolean {
    return this.handedOff
  }
  durable = async (): Promise<boolean> => !this.fenced
  wake = (ack: () => void): void => void (this.wakeAck = ack)

  async detachForQuit(lease: L): Promise<void> {
    if (lease.handedOff || ![...this.leases()].includes(lease)) {
      return
    }
    this.fenced = true
    lease.handedOff = true
    this.unregister(lease)
    this.settleQuit()
  }

  settleQuit(): void {
    if (!providerRelayQuitting() || this.handedOff || this.isExited()) {
      return
    }
    const leases = [...this.leases()]
    if (leases.some((lease) => !lease.handedOff)) {
      return
    }
    this.handedOff = true
    if (leases.length > 0 || this.keepsUnopenedWork()) {
      const chatKey = this.chatKey()
      trackProviderRelayQuitWork(
        this.fencedOpenWork().then((open) => detachProviderRelayForQuit(chatKey, open))
      )
    } else {
      trackProviderRelayQuitWork(this.stop())
    }
  }

  async handToDaemon(open: Record<string, string[][]> | null): Promise<boolean> {
    this.toDaemon = true
    const handed = await detachProviderRelayToDaemon(this.chatKey(), () => open, this.handBack)
    this.toDaemon = handed
    if (!handed) {
      this.unfence()
    }
    return handed
  }

  unfence(): void {
    if (this.fenced && !providerRelayQuitting()) {
      this.fenced = false
      this.wakeAck?.()
    }
  }

  async fencedOpenWork(): Promise<Record<string, string[][]> | null> {
    this.fenced = true
    return this.readOpenWork()
  }
}
