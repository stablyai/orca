import { loadBrowserHub } from '../../../browser/hub/browser-hub-loader'
import {
  prepareRuntimeEnvironmentBrowserPlacement as prepare,
  type PlacementHost
} from './prepare-browser-placement'

export { lastKnownServerCanStream } from './prepare-browser-placement'

async function loadDesktopPlacementHost(): Promise<PlacementHost> {
  const [host] = await Promise.all([
    import('../../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime'),
    loadBrowserHub()
  ])
  return {
    startHost: host.startPairedRuntimeBrowserClientHost,
    closeHost: host.closePairedRuntimeBrowserClientHostEnvironment
  }
}

export function prepareRuntimeEnvironmentBrowserPlacement(
  userDataPath: string,
  args: Parameters<typeof prepare>[1]
) {
  return prepare(userDataPath, args, loadDesktopPlacementHost)
}
