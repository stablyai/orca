import { loadBrowserHub } from '../../../browser/hub/browser-hub-loader'
import {
  prepareNextTabPlacement,
  prepareRuntimeEnvironmentBrowserPlacement as prepare,
  type PlacementHost
} from './prepare-browser-placement'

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

export function prepareDesktopNextTabPlacement(
  userDataPath: string,
  selector: string,
  enabled: boolean
) {
  return prepareNextTabPlacement(userDataPath, selector, enabled, loadDesktopPlacementHost)
}
