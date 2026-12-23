import {
  capturePairedRuntimeBrowserClientRetirement,
  hasLoadedPairedRuntimeBrowserClientHosts
} from '../../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { captureDesktopBrowserBridgeRetirement } from '../../browser/desktop-browser-bridge-reconcile'

const routeHolds = new Map<string, number>()

export function holdRuntimeEnvironmentBrowserAdmission(environmentId: string): () => void {
  routeHolds.set(environmentId, (routeHolds.get(environmentId) ?? 0) + 1)
  return () => {
    const remaining = (routeHolds.get(environmentId) ?? 1) - 1
    if (remaining === 0) {
      routeHolds.delete(environmentId)
    } else {
      routeHolds.set(environmentId, remaining)
    }
  }
}

export function requireRuntimeEnvironmentBrowserAdmission(environmentId: string): void {
  if (routeHolds.has(environmentId)) {
    throw new Error('Browser routes are reconnecting after a server update. Try again.')
  }
}

export function captureRuntimeEnvironmentBrowserRetirement(environmentId: string) {
  const retireBridge = captureDesktopBrowserBridgeRetirement(environmentId)
  const retireClient = capturePairedRuntimeBrowserClientRetirement(environmentId)
  if (!retireBridge && !retireClient) {
    return
  }
  return async (): Promise<void> => {
    try {
      retireBridge?.()
    } finally {
      await retireClient?.()
    }
  }
}

/** Called by full invalidation when there is no captured browser owner. */
export async function retireRuntimeEnvironmentBrowserClients(environmentId: string): Promise<void> {
  if (!hasLoadedPairedRuntimeBrowserClientHosts()) {
    return
  }
  const { retirePairedRuntimeBrowserClientHostEnvironment } =
    await import('../../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime')
  try {
    await retirePairedRuntimeBrowserClientHostEnvironment(
      environmentId,
      new Error('Runtime environment transport was invalidated')
    )
  } catch (error) {
    console.warn('[runtime-environments] browser client host retirement failed:', error)
  }
}
