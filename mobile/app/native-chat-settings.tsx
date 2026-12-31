import { AppPageRoute } from '../src/mobile-web-shell/app-page/AppPageRoute'
import BuiltIn from '../src/settings/native-chat-settings-screen'

export default function ChatSettingsRoute() {
  return <AppPageRoute pathname="/native-chat-settings" builtIn={BuiltIn} />
}
