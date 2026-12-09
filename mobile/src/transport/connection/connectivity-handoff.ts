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
export class ConnectivityHandoffs {
  private count = 0
  private online: boolean | undefined
  private type: string | null | undefined

  note(state: NetworkStateReport): void {
    const online = state.isConnected === true && state.isInternetReachable !== false
    const type = state.type ?? null
    // The first report is a baseline: an app starting online has nothing to recover from.
    if (online && this.online !== undefined && (!this.online || type !== this.type)) {
      this.count += 1
    }
    this.online = online
    this.type = online ? type : this.type
  }

  current = (): number => this.count
}

/** The app's network reports, fed by the revival triggers and read by each host's Relay recovery. */
export const connectivityHandoffs = new ConnectivityHandoffs()
