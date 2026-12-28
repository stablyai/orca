/**
 * A phone that starts holding Orca's own moves during a run whose bridge is offline: nothing would
 * move the waiting projects, so they come back online for the rest of the run.
 */
import { wslBridgeOffline } from '../../wsl/host-lifecycle/wsl-bridge-offline'
import { holdWslBridgeOnlineForPhone } from '../../wsl/host-lifecycle/wsl-bridge-offline-rollout'
import type { relayedPhoneHold, RelayedPhoneRegistry } from './wsl-move-relayed-phones'

type PhoneHold = () => ReturnType<typeof relayedPhoneHold>

export type PairedDevicesSource = {
  /** Null until the pairing server has loaded it, or when it could not. */
  list: () => RelayedPhoneRegistry | null
  /** False while a null list may still load: that hold says nothing about phones yet. */
  settled: () => boolean
}

export function phoneHoldKeepingBridgeOnline(
  phoneHold: PhoneHold,
  settled: PairedDevicesSource['settled']
): PhoneHold {
  return () => {
    const hold = phoneHold()
    if (hold && settled() && wslBridgeOffline()) {
      holdWslBridgeOnlineForPhone()
    }
    return hold
  }
}
