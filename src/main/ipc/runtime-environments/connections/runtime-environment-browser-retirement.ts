import {
  capturePairedRuntimeBrowserClientRetirement,
  hasLoadedPairedRuntimeBrowserClientHosts
} from '../../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { captureDesktopBrowserBridgeRetirement } from '../../browser/desktop-browser-bridge-reconcile'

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
