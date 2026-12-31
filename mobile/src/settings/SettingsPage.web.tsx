import { NothingChosen, SettingsPanes } from './SettingsPanes.web'
import SettingsHomeScreen from './screens/settings-home'
import { provideHomePanes, useHasHomePanes } from '../layout/use-home-panes.web'

provideHomePanes((screen) => <SettingsPanes>{screen}</SettingsPanes>)

/** Settings' list as a page draws it. On an iPhone Duo the layout draws it, beside the page it opened. */
export default function SettingsPage() {
  return useHasHomePanes() ? <NothingChosen /> : <SettingsHomeScreen />
}
