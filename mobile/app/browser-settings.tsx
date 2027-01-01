import { AppPageRoute } from '../src/mobile-web-shell/app-page/AppPageRoute'
import BuiltIn from '../src/settings/browser-settings-screen'

export default function BrowserSettingsRoute() {
  return <AppPageRoute pathname="/browser-settings" builtIn={BuiltIn} />
}
