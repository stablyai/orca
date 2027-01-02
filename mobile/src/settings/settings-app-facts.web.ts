import { useAppSettings } from '../mobile-web-shell/bridge/app-page/page-app-settings'
import type { SettingsAppFacts } from './settings-app-facts'

export function useSettingsAppFacts(): SettingsAppFacts {
  const settings = useAppSettings()
  const account = settings?.account
  return {
    tailscaleState: settings?.tailscaleState,
    account: account
      ? {
          methods: [],
          account: account.email === null ? null : { email: account.email },
          signedOutByService: account.signedOut,
          lastProblem: null
        }
      : 'off',
    version: settings?.version ?? null,
    versionLabel: settings?.versionLabel ?? '',
    updateAvailable: Boolean(settings?.appUpdate?.available)
  }
}
