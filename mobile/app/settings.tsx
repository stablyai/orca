import { AppPageRoute } from '../src/mobile-web-shell/app-page/AppPageRoute'
import { BRIDGE_TAILSCALE_SETTINGS_GRANT } from '../src/mobile-web-shell/bridge/app-page/bridge-app-page-names'
import { hasTailscale } from '../src/tailscale/tailscale'
import BuiltIn from '../src/settings/screens/settings-home'

export default function SettingsRoute() {
  return (
    <AppPageRoute
      pathname="/settings"
      builtIn={BuiltIn}
      requiredGrant={hasTailscale() ? BRIDGE_TAILSCALE_SETTINGS_GRANT : undefined}
    />
  )
}
