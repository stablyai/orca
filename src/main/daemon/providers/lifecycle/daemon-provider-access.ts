import { setLocalPtyProvider } from '../../../ipc/pty/provider/registry'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { DaemonIdleRetirementResult } from '../adapter/daemon-pty-runtime-state'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import { isDegradedDaemonProvider } from '../routing/is-degraded-daemon-provider'
import { getCurrentDaemonAdapter, type DaemonProvider } from './daemon-provider-routing'

export let adapter: DaemonProvider | null = null

export function clearDaemonProvider(): void {
  adapter = null
}

// Keep module state and the quit-time provider reference in sync.
export function replaceDaemonProvider(newAdapter: DaemonProvider, installation?: 'startup'): void {
  adapter = newAdapter
  setLocalPtyProvider(newAdapter, installation)
}

/** Atomically fence new daemon terminals and retire only an idle, single-generation daemon. */
export async function requestIdleDaemonRetirement(
  expected?: ReadonlyMap<DaemonPtyAdapter, string | null>,
  canDispatch?: () => boolean
): Promise<DaemonIdleRetirementResult> {
  if (!adapter || isDegradedDaemonProvider(adapter)) {
    return { state: 'unverifiable' }
  }
  if (adapter instanceof DaemonPtyRouter) {
    return adapter.requestIdleRetirement(expected, canDispatch)
  }
  const instance = expected?.get(adapter)
  if (expected && (expected.size !== 1 || !instance)) {
    return { state: 'unverifiable' }
  }
  return adapter.requestIdleRetirement(instance ?? undefined, canDispatch)
}

/** Whether an idle-retirement attempt left the daemon refusing new terminals. */
export function isDaemonTerminalAdmissionClosed(): boolean {
  if (!adapter || isDegradedDaemonProvider(adapter)) {
    return false
  }
  // Fresh terminals go to the current generation, behind the router's own fence.
  return (
    (adapter instanceof DaemonPtyRouter && adapter.retirement.admissionClosed) ||
    getCurrentDaemonAdapter(adapter).isIdleRetirementAdmissionClosed()
  )
}

/** The current daemon generation's last authenticated identity, even while disconnected. */
export function getCurrentDaemonLastAuthenticatedIdentity() {
  return adapter && !isDegradedDaemonProvider(adapter)
    ? (getCurrentDaemonAdapter(adapter).getLastAuthenticatedDaemonIdentity?.() ?? null)
    : null
}

/** The pid the current daemon generation last authenticated as, if it ever did. */
export const getCurrentDaemonPid = (): number | null =>
  getCurrentDaemonLastAuthenticatedIdentity()?.pid ?? null

/** Reopens terminal admission when an idle-retirement attempt did not retire the daemon. */
export function releaseDaemonRetirementFence(): void {
  if (adapter && !isDegradedDaemonProvider(adapter)) {
    adapter.releaseIdleRetirementFence()
  }
}

/** The current daemon's client when it can relay chat agents. */
export function getProviderRelayHostClient(): DaemonClient | null {
  return adapter && !isDegradedDaemonProvider(adapter)
    ? getCurrentDaemonAdapter(adapter).getProviderRelayClient()
    : null
}

export function getProviderProcessHostClient() {
  return adapter && !isDegradedDaemonProvider(adapter)
    ? getCurrentDaemonAdapter(adapter).getProviderProcessClient()
    : null
}
