// BrowserWindow options shared by every full desktop window: main and the secondary windows.

import type { BrowserWindowConstructorOptions } from 'electron'
import { formatBrowserClientHostIdArgument } from '../../shared/browser/client-hosting/browser-client-host-id-argument'
import { formatHiddenWindowFramePumpArgument } from '../../shared/app-lifecycle/windows/hidden-window-frame-pump'
import {
  formatWindowMaterialArgument,
  type WindowMaterial
} from '../../shared/app-lifecycle/windows/window-material'
import {
  formatWindowKeyArgument,
  formatWindowKindArgument,
  type PreloadWindowKind
} from '../../shared/window-ownership/window-identity-arguments'
import { getBrowserClientHostId } from '../browser/client-hosts/lifecycle/browser-client-host-id'
import { isSignInRequiredByManagedPolicy } from '../orca-profiles/managed-policy/managed-policy-state'
import {
  TITLEBAR_CSS_CENTER,
  TRAFFIC_LIGHT_RADIUS,
  TRAFFIC_LIGHT_X
} from './main-window/main-window-visual-lifecycle'
import { windowMaterialOptions } from './presentation/window-material-options'
import { sharedPreloadWindowArguments } from './shared-preload-window-arguments'

export function fullWindowChromeOptions(
  windowMaterial: WindowMaterial,
  opaqueBackground: string
): BrowserWindowConstructorOptions {
  return {
    // Deliver the app-activating click on macOS instead of requiring a second click.
    acceptFirstMouse: true,
    ...windowMaterialOptions(windowMaterial, process.platform, opaqueBackground),
    // Keep macOS traffic lights inset; hide Windows native chrome to avoid duplicate titlebars.
    titleBarStyle:
      process.platform === 'darwin'
        ? 'hiddenInset'
        : process.platform === 'win32'
          ? 'hidden'
          : undefined,
    // Linux ignores hidden titleBarStyle; remove its native frame to avoid duplicate titlebars.
    ...(process.platform === 'linux' ? { frame: false } : {}),
    // Start at 1x traffic-light position; syncTrafficLightPosition follows zoom.
    ...(process.platform === 'darwin'
      ? {
          trafficLightPosition: {
            x: TRAFFIC_LIGHT_X,
            y: TITLEBAR_CSS_CENTER - TRAFFIC_LIGHT_RADIUS
          }
        }
      : {})
  }
}

/** Host identity goes in at birth so the renderer has it before the first snapshot. */
export function fullWindowPreloadArguments(
  windowKey: string,
  kind: PreloadWindowKind,
  windowMaterial: WindowMaterial,
  pumpHiddenFrames: boolean
): string[] {
  return [
    formatBrowserClientHostIdArgument(getBrowserClientHostId()),
    formatWindowKeyArgument(windowKey),
    formatWindowKindArgument(kind),
    ...(isSignInRequiredByManagedPolicy() ? ['--orca-managed-device'] : []),
    ...(windowMaterial === 'off' ? [] : [formatWindowMaterialArgument(windowMaterial)]),
    ...(pumpHiddenFrames ? [formatHiddenWindowFramePumpArgument()] : []),
    ...sharedPreloadWindowArguments()
  ]
}
