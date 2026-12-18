import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { AppearanceInterfaceSection } from './AppearanceInterfaceSection'

const settings = getDefaultSettings('/home/fixture')

const englishSettings = { ...settings, uiLanguage: 'en' as const }

export const macMenuBar = defineFixture({
  width: 800,
  // English copy, whatever locale the fixture browser reports.
  store: { settings: englishSettings },
  render: () => (
    <SettingsGroup>
      <AppearanceInterfaceSection
        settings={englishSettings}
        updateSettings={() => {}}
        applyTheme={() => {}}
        fontSuggestions={[]}
        isDesktopMac
        supportsSystemTray={false}
        isDesktopWindows={false}
      />
    </SettingsGroup>
  ),
  // The menu-bar rows live in the advanced disclosure.
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('[data-settings-group-disclosure] > button')?.click()
  }
})

export const windowsTray = defineFixture({
  width: 800,
  store: { settings: englishSettings },
  render: () => (
    <SettingsGroup>
      <AppearanceInterfaceSection
        settings={englishSettings}
        updateSettings={() => {}}
        applyTheme={() => {}}
        fontSuggestions={[]}
        isDesktopMac={false}
        supportsSystemTray
        isDesktopWindows
      />
    </SettingsGroup>
  ),
  // The tray rows live in the advanced disclosure.
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('[data-settings-group-disclosure] > button')?.click()
  }
})

export const languageMenu = defineFixture({
  width: 800,
  render: () => (
    <SettingsGroup>
      <AppearanceInterfaceSection
        settings={settings}
        updateSettings={() => {}}
        applyTheme={() => {}}
        fontSuggestions={[]}
        isDesktopMac={false}
        supportsSystemTray={false}
        isDesktopWindows={false}
      />
    </SettingsGroup>
  ),
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-label="Language"]')?.click()
  }
})
