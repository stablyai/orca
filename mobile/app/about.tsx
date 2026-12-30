import { AppPageRoute } from '../src/mobile-web-shell/app-page/AppPageRoute'
import BuiltIn from '../src/settings/screens/about'

export default function AboutRoute() {
  return <AppPageRoute pathname="/about" builtIn={BuiltIn} />
}
