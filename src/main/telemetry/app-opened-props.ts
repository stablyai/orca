import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  getCachedWindowsSigningProvider,
  readWindowsSigningProvider,
  warmWindowsSigningProvider,
  type WindowsSigningProvider
} from './signing-provider'

export type AppOpenedMainOwnedProps = {
  agent_dashboard_enabled: boolean
  bun_aot_runtime_enabled: boolean
  automatic_account_switching: boolean
  signing_provider?: WindowsSigningProvider
}

let appOpenedTrackedThisSession = false
let appOpenedPendingThisSession = false

export function resetAppOpenedForSession(): void {
  appOpenedTrackedThisSession = false
  appOpenedPendingThisSession = false
  warmWindowsSigningProvider()
}

export function mergeAppOpenedProps(
  callerProps: Readonly<Record<string, unknown>>,
  settings: GlobalSettings,
  platform: NodeJS.Platform = process.platform
): Record<string, unknown> {
  // Strip caller-supplied signing_provider so non-Windows renderers cannot spoof it.
  const { signing_provider: _ignored, ...rest } = callerProps
  const signingProvider =
    platform === 'win32' ? (getCachedWindowsSigningProvider(platform) ?? 'unsigned') : undefined
  return {
    ...rest,
    agent_dashboard_enabled: settings.experimentalAgentDashboardPopout === true,
    bun_aot_runtime_enabled: settings.experimentalBunAotRuntime === true,
    automatic_account_switching: settings.automaticAccountSwitching === true,
    ...(signingProvider ? { signing_provider: signingProvider } : {})
  }
}

export function runAppOpenedOnce(emit: () => boolean): void {
  if (appOpenedTrackedThisSession || appOpenedPendingThisSession) {
    return
  }
  const run = (): void => {
    appOpenedPendingThisSession = false
    if (!appOpenedTrackedThisSession) {
      appOpenedTrackedThisSession = emit()
    }
  }
  if (process.platform === 'win32' && getCachedWindowsSigningProvider() === undefined) {
    appOpenedPendingThisSession = true
    void readWindowsSigningProvider().then(run)
    return
  }
  run()
}
