import { AppPageRoute } from '../src/mobile-web-shell/app-page/AppPageRoute'
import BuiltIn from '../src/settings/screens/terminal-keys'

export default function TerminalKeysRoute() {
  return <AppPageRoute pathname="/terminal-keys" builtIn={BuiltIn} />
}
