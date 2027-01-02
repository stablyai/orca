/** One OS network report: expo-network's NetworkState, as much of it as a handoff needs. */
export type NetworkStateReport = {
  isConnected?: boolean | null
  isInternetReachable?: boolean | null
  type?: string | null
}

/**
 * Counts connectivity handoffs (STA-20052): the phone regaining a network it had lost (cellular back,
 * Wi-Fi rejoined, a captive portal cleared) or moving to another network type. iOS repeats reports
 * for an unchanged network, so a repeat is not a handoff. Each host's Relay recovery dials at most
 * once per handoff.
 */
class ConnectivityHandoffs {
  private count = 0
  private connected: boolean | undefined
  private online: boolean | undefined
  private type: string | null | undefined

  note(state: NetworkStateReport): void {
    const connected = state.isConnected === true
    const online = connected && state.isInternetReachable !== false
    const type = state.type ?? null
    // The first report is a baseline: an app starting online has nothing to recover from.
    if (online && this.online !== undefined && (!this.online || type !== this.type)) {
      this.count += 1
    }
    if (typeof state.isConnected === 'boolean') {
      this.connected = state.isConnected
    }
    this.online = online
    this.type = online ? type : this.type
  }

  /** Records an active-path IP change (e.g., Android VPN toggle while network type stays CELLULAR). */
  notePathChange(): void {
    if (this.online === true) {
      this.count += 1
    }
  }

  current = (): number => this.count

  /** True until the OS explicitly reports disconnected; LAN-only Wi-Fi counts as connected. */
  isConnected = (): boolean => this.connected !== false
}

/** The app's network reports, fed by the revival triggers and read by each host's Relay recovery. */
export const connectivityHandoffs = new ConnectivityHandoffs()
