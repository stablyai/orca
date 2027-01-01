import { sshHoldsChanged } from '../../../ssh/application/ssh-holds-changed'
import {
  requestDesktopBrowserBridgeReconcile,
  resetDesktopBrowserBridgeEnvironment
} from '../../desktop-browser-bridge/desktop-browser-bridge-reconcile'
import { stopWaitingForManagedOrcadStarts } from '../../../managed-server/lifecycle/orcad-managed-start-tracking'
import { pairedTeammateViewHost } from '#shared/remote-runtime/pairing/paired-teammate-views'

export const RUNTIME_MANUALLY_DISCONNECTED_MESSAGE = 'Runtime environment is manually disconnected.'

/** Environment id → why it is held disconnected, as the user reads it. */
const manualDisconnectReasons = new Map<string, string>()
/** Held since launch by a host's reconnect opt-out, with no user Disconnect of the server since. */
const launchHolds = new Set<string>()
/** Environment id → how many times the user has disconnected it; a later reconnect keeps it. */
const manualDisconnects = new Map<string, number>()

/** A teammate view is disconnected with the paired server it reaches. */
function disconnectedServerId(environmentId: string): string {
  return pairedTeammateViewHost(environmentId) ?? environmentId
}

export function heldRuntimeEnvironments(): { id: string; reason: string; launch: boolean }[] {
  return Array.from(manualDisconnectReasons, ([id, reason]) => ({
    id,
    reason,
    launch: launchHolds.has(id)
  }))
}

export function markRuntimeEnvironmentManuallyDisconnected(
  environmentId: string,
  reason: string = RUNTIME_MANUALLY_DISCONNECTED_MESSAGE
): void {
  holdEnvironment(environmentId, reason, false)
}

function holdEnvironment(environmentId: string, reason: string, launch: boolean): void {
  manualDisconnectReasons.set(environmentId, reason)
  if (launch) {
    launchHolds.add(environmentId)
  } else {
    launchHolds.delete(environmentId)
  }
  manualDisconnects.set(environmentId, (manualDisconnects.get(environmentId) ?? 0) + 1)
  sshHoldsChanged()
  // Disconnect must revoke the server's desktop browser access immediately.
  resetDesktopBrowserBridgeEnvironment(environmentId)
  stopWaitingForManagedOrcadStarts(environmentId)
}

export function holdRuntimeEnvironmentAtLaunch(environmentId: string, reason: string): void {
  holdEnvironment(environmentId, reason, true)
}

export function isRuntimeEnvironmentHeldAtLaunch(environmentId: string): boolean {
  return launchHolds.has(disconnectedServerId(environmentId))
}

export function clearRuntimeEnvironmentManualDisconnect(environmentId: string): void {
  launchHolds.delete(environmentId)
  if (manualDisconnectReasons.delete(environmentId)) {
    sshHoldsChanged()
  }
  requestDesktopBrowserBridgeReconcile()
}

export function isRuntimeEnvironmentManuallyDisconnected(environmentId: string): boolean {
  return manualDisconnectReasons.has(disconnectedServerId(environmentId))
}

export function runtimeEnvironmentManualDisconnectReason(environmentId: string): string {
  return (
    manualDisconnectReasons.get(disconnectedServerId(environmentId)) ??
    RUNTIME_MANUALLY_DISCONNECTED_MESSAGE
  )
}

/** Counts the user's disconnects of an environment. Work started before one compares the count
 *  instead of the current flag, which a reconnect in between (such as a VM wake's own connect)
 *  clears. */
export function runtimeEnvironmentManualDisconnectCount(environmentId: string): number {
  return manualDisconnects.get(disconnectedServerId(environmentId)) ?? 0
}
