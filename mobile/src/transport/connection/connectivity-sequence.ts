// Bumps when the phone regains connectivity or internet reachability, or changes network type; repeats don't.
let sequence = 0
let lastNetwork: string | null = null

export function recordNetworkState(
  connected: boolean,
  type: string,
  reachable?: boolean | null
): void {
  // Android can report reachability false -> true (captive portal) with connected and type unchanged.
  const network = connected && reachable !== false ? type : null
  if (network !== lastNetwork) {
    lastNetwork = network
    if (network !== null) {
      sequence += 1
    }
  }
}

export const readConnectivitySequence = (): number => sequence
