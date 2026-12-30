import { AppPageRoute } from '../src/mobile-web-shell/app-page/AppPageRoute'
import BuiltIn from '../src/settings/appearance-settings-screen'

export default function AppearanceSettingsRoute() {
  return <AppPageRoute pathname="/appearance-settings" builtIn={BuiltIn} />
}
