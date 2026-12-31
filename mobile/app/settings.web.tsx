import { NothingChosen, SettingsPanes } from '../src/settings/SettingsPanes.web'
import SettingsHomeScreen from '../src/settings/screens/settings-home'
import { provideHomePanes, useHasHomePanes } from '../src/layout/use-home-panes.web'

provideHomePanes((screen) => <SettingsPanes>{screen}</SettingsPanes>)

/** Settings' list as a page draws it. On an iPhone Duo the layout draws it, beside the page it opened. */
export default function SettingsPage() {
  return useHasHomePanes() ? <NothingChosen /> : <SettingsHomeScreen />
}
