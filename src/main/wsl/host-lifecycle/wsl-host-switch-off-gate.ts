// With "WSL distros as hosts" off, only the user's Connect, Start or Add makes a saved host's first
// connect this session; no runtime call or focus does. A host that reached Ready behaves as before.
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import { wslBridgeOffline } from './wsl-bridge-offline'

/** `readyGeneration`: how often the host reached Ready this session (0: never). */
export function wslHostFirstConnectRefused(
  gate: { isEnabled: () => boolean },
  readyGeneration: number
): boolean {
  return readyGeneration === 0 && !gate.isEnabled()
}

/**
 * A focus never connects with the switch off. Once the bridge is offline (decision 4) that holds
 * even for a host that reached Ready earlier: off means off; only the user's Connect connects it.
 */
export function wslHostFocusRefused(
  gate: { deps: { isEnabled: () => boolean }; ready: ReadonlyMap<string, number> },
  record: WslHostDeploymentRecord
): boolean {
  if (wslBridgeOffline() && !gate.deps.isEnabled()) {
    return true
  }
  return wslHostFirstConnectRefused(
    gate.deps,
    gate.ready.get(wslDistroHolderKey(record.distro)) ?? 0
  )
}

// Hosts whose distro state a refusal already read this session: one cold read each, not one per call.
const stateRead = new Set<string>()

/** True the first time only: that refusal reads whether the distro is stopped, so it can offer Start. */
export function takeWslHostSwitchOffStateRead(environmentId: string): boolean {
  if (stateRead.has(environmentId)) {
    return false
  }
  stateRead.add(environmentId)
  return true
}

/** A removed host's read goes with it: one added again later reads its distro afresh. */
export function forgetWslHostSwitchOffStateRead(environmentId: string): void {
  stateRead.delete(environmentId)
}

/** Test-only: forget every host's read. */
export function resetWslHostSwitchOffStateReadsForTests(): void {
  stateRead.clear()
}
