import { AppPageRoute } from '../src/mobile-web-shell/app-page/AppPageRoute'
import BuiltIn from '../src/settings/screens/terminal-font-settings'

export default function TerminalFontSettingsRoute() {
  return <AppPageRoute pathname="/terminal-font-settings" builtIn={BuiltIn} />
}
