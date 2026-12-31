import { AppPageRoute } from '../src/mobile-web-shell/app-page/AppPageRoute'
import BuiltIn from '../src/settings/screens/voice-settings'

export default function VoiceSettingsRoute() {
  return <AppPageRoute pathname="/voice-settings" builtIn={BuiltIn} />
}
