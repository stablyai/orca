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
import { isDesktopCoreOwnerBackend } from '../../shared/backend/desktop-core-owner-switch'
import { getBrowserClientHostId } from '../browser/client-hosts/lifecycle/browser-client-host-id'
import { isSignInRequiredByManagedPolicy } from '../orca-profiles/managed-policy/managed-policy-state'
import { mainProcessState as state } from '../startup/main-process-state'
import { isTelemetryEnabled, telemetrySettings } from '../telemetry/client'
import { isHealthSampled } from '../telemetry/event-sampling'
import {
  TITLEBAR_CSS_CENTER,
  TRAFFIC_LIGHT_RADIUS,
  TRAFFIC_LIGHT_X
} from './main-window/main-window-visual-lifecycle'
import { windowMaterialOptions } from './presentation/window-material-options'
import { nativeTitleBarOptions } from './presentation/window-title-bar-overlay'
import { sharedPreloadWindowArguments } from './shared-preload-window-arguments'

export function fullWindowChromeOptions(
  windowMaterial: WindowMaterial,
  opaqueBackground: string,
  dark: boolean,
  linuxTilingWindowMode: boolean
): BrowserWindowConstructorOptions {
  return {
    // Deliver the app-activating click on macOS instead of requiring a second click.
    acceptFirstMouse: true,
    ...windowMaterialOptions(windowMaterial, process.platform, opaqueBackground),
    ...nativeTitleBarOptions(process.platform, dark, linuxTilingWindowMode),
    // Disable GTK CSD shadow on Linux (shows as a light border on tiling WMs until maximized, #8972).
    ...(process.platform === 'linux' ? { hasShadow: false } : {}),
    // Start at 1x traffic-light position; syncWindowChrome follows zoom.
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
  pumpHiddenFrames: boolean,
  hasNativeTitleBarOverlay: boolean
): string[] {
  return [
    formatBrowserClientHostIdArgument(getBrowserClientHostId()),
    formatWindowKeyArgument(windowKey),
    formatWindowKindArgument(kind),
    ...(isSignInRequiredByManagedPolicy() ? ['--orca-managed-device'] : []),
    // Backend mode opens windows before settings arrive in main; pass the flag and let the backend sample.
    ...((isDesktopCoreOwnerBackend() && !state.isServeMode) ||
    (isTelemetryEnabled() && isHealthSampled(telemetrySettings()?.installId))
      ? ['--orca-health-sample']
      : []),
    ...(hasNativeTitleBarOverlay ? ['--orca-title-bar-overlay'] : []),
    ...(windowMaterial === 'off' ? [] : [formatWindowMaterialArgument(windowMaterial)]),
    ...(pumpHiddenFrames ? [formatHiddenWindowFramePumpArgument()] : []),
    ...sharedPreloadWindowArguments(true)
  ]
}
