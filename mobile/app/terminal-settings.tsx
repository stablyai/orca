import { AppPageRoute } from '../src/mobile-web-shell/app-page/AppPageRoute'
import BuiltIn from '../src/settings/screens/terminal-settings'

export default function TerminalSettingsRoute() {
  return <AppPageRoute pathname="/terminal-settings" builtIn={BuiltIn} />
}
