import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { readWindowsSigningProvider, type WindowsSigningProvider } from './signing-provider'

export type AppOpenedMainOwnedProps = {
  agent_dashboard_enabled: boolean
  bun_aot_runtime_enabled: boolean
  automatic_account_switching: boolean
  signing_provider?: WindowsSigningProvider
}

export function buildAppOpenedMainOwnedProps(settings: GlobalSettings): AppOpenedMainOwnedProps {
  const signingProvider = readWindowsSigningProvider()
  return {
    agent_dashboard_enabled: settings.experimentalAgentDashboardPopout === true,
    bun_aot_runtime_enabled: settings.experimentalBunAotRuntime === true,
    automatic_account_switching: settings.automaticAccountSwitching === true,
    ...(signingProvider ? { signing_provider: signingProvider } : {})
  }
}
