import type { RelayReconnectController } from '../relay/mobile-relay-reconnect-controller'
import type { StableLogicalRpcClient } from './stable-logical-rpc-client'
import type { ForegroundNudgeReason } from './connection-state'
import { readConnectivitySequence } from './connectivity-sequence'

export class MobileEndpointNudgeRouter {
  // Undefined until read, so a join before the first read still counts as a change.
  private lastLocalNetwork: string | null | undefined
  // Reads can settle out of order; a result older than the last applied one is stale.
  private readsStarted = 0
  private lastAppliedRead = 0
  private connectivitySeen = readConnectivitySequence()
  // A regained or moved network owes Relay one backoff reset; kept until a demand dials (not mid direct dial).
  private resetOwed = false

  constructor(
    private readonly args: {
      logical: StableLogicalRpcClient
      controller: RelayReconnectController
      isStopped: () => boolean
      isForeground: () => boolean
      setForeground: (foreground: boolean) => void
      scheduleDirectProbe: () => void
      readLocalNetwork: () => Promise<string | null>
      onLocalNetworkArrival: () => void
    }
  ) {
    void args.readLocalNetwork().then(
      (network) => {
        // Once a nudge reads, this result may predate its network, so it can't be the baseline.
        if (this.readsStarted === 0) {
          this.lastLocalNetwork = network
        }
      },
      () => {}
    )
  }

  nudge(reason: ForegroundNudgeReason): void {
    const { args } = this
    if (args.isStopped()) {
      return
    }
    if (!args.isForeground()) {
      // Background handoffs must not reopen billed relay splices; focus/resume imply visibility even before AppState catches up.
      if (reason === 'network-change') {
        return
      }
      args.setForeground(true)
    }
    args.controller.handleActiveNudge(args.logical, reason)
    // Regained connectivity (cellular back, the same Wi-Fi rejoined) owes a reset; a resume already reset.
    const connectivity = readConnectivitySequence()
    if (connectivity !== this.connectivitySeen) {
      this.connectivitySeen = connectivity
      this.resetOwed = reason === 'network-change'
    } else if (reason === 'app-resume') {
      this.resetOwed = false
    }
    if (reason !== 'network-change') {
      args.scheduleDirectProbe()
    }
    // The phone usually joins home Wi-Fi in a pocket, so a resume can be the first sight of the new network.
    if (reason !== 'focus') {
      void this.routeNetworkChange(reason)
    }
  }

  // iOS repeats callbacks for an unchanged network; only a move onto a new Wi-Fi network is an arrival.
  private async routeNetworkChange(reason: ForegroundNudgeReason): Promise<void> {
    const read = ++this.readsStarted
    let network: string | null
    try {
      network = await this.args.readLocalNetwork()
    } catch {
      // Keep the baseline: a failed read isn't a move.
      if (!this.args.isStopped()) {
        this.args.scheduleDirectProbe()
        this.payOwedReset()
      }
      return
    }
    if (read < this.lastAppliedRead || this.args.isStopped()) {
      return
    }
    this.lastAppliedRead = read
    const moved = network !== this.lastLocalNetwork
    this.lastLocalNetwork = network
    // One reset per handoff, whichever signal saw it; repeated callbacks for the same network owe none.
    if (moved && reason === 'network-change') {
      this.resetOwed = true
    }
    this.payOwedReset()
    if (!moved) {
      return
    }
    if (network === null) {
      this.args.scheduleDirectProbe()
    } else {
      this.args.onLocalNetworkArrival()
    }
  }

  private payOwedReset(): void {
    if (this.resetOwed && this.args.controller.handleDemand(this.args.logical)) {
      this.resetOwed = false
    }
  }
}
