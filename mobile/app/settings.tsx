import { AppPageRoute } from '../src/mobile-web-shell/app-page/AppPageRoute'
import BuiltIn from '../src/settings/screens/settings-home'

export default function SettingsRoute() {
  return <AppPageRoute pathname="/settings" builtIn={BuiltIn} />
}
