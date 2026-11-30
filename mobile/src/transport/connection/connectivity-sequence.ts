// Bumps when the phone regains connectivity or changes network type; repeated OS callbacks for one network don't.
let sequence = 0
let lastNetwork: string | null = null

export function recordNetworkState(connected: boolean, type: string): void {
  const network = connected ? type : null
  if (network !== lastNetwork) {
    lastNetwork = network
    if (network !== null) {
      sequence += 1
    }
  }
}

export const readConnectivitySequence = (): number => sequence
