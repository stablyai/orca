import { AppPageRoute } from '../src/mobile-web-shell/app-page/AppPageRoute'
import BuiltIn from '../src/settings/screens/notifications'

export default function NotificationsRoute() {
  return <AppPageRoute pathname="/notifications" builtIn={BuiltIn} />
}
