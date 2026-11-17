import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import type { SettingsSearchEntry } from '../../search/settings-search'
import {
  getLinkRoutingBackgroundSearchEntry,
  getLinkRoutingExistingTabSearchEntry
} from './browser-link-routing-copy'
import { useTranslate } from '../../../../i18n/use-translate'
import { BrowserLinkPlacementSetting } from './BrowserLinkPlacementSetting'

type BrowserLinkOpeningToggleKey = 'openLinksInAppInBackground' | 'openLinksInExistingBrowserTab'

type BrowserLinkOpeningToggleProps<Key extends BrowserLinkOpeningToggleKey> = {
  settings: Pick<GlobalSettings, Key>
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

function BrowserLinkOpeningToggle({
  entry,
  checked,
  onToggle
}: {
  entry: SettingsSearchEntry
  checked: boolean
  onToggle: () => void
}): React.JSX.Element {
  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
    >
      <div className="ml-4 border-l border-border pl-4">
        <SettingsSwitchRow
          label={entry.title}
          description={entry.description}
          checked={checked}
          onChange={onToggle}
        />
      </div>
    </SearchableSetting>
  )
}

export function BrowserLinkRoutingBackgroundSetting({
  settings,
  updateSettings
}: BrowserLinkOpeningToggleProps<'openLinksInAppInBackground'>): React.JSX.Element {
  const t = useTranslate()
  return (
    <BrowserLinkOpeningToggle
      entry={getLinkRoutingBackgroundSearchEntry(t)}
      checked={settings.openLinksInAppInBackground === true}
      onToggle={() =>
        updateSettings({
          openLinksInAppInBackground: settings.openLinksInAppInBackground !== true
        })
      }
    />
  )
}

export function BrowserLinkRoutingExistingTabSetting({
  settings,
  updateSettings
}: BrowserLinkOpeningToggleProps<'openLinksInExistingBrowserTab'>): React.JSX.Element {
  const t = useTranslate()
  return (
    <BrowserLinkOpeningToggle
      entry={getLinkRoutingExistingTabSearchEntry(t)}
      checked={settings.openLinksInExistingBrowserTab === true}
      onToggle={() =>
        updateSettings({
          openLinksInExistingBrowserTab: settings.openLinksInExistingBrowserTab !== true
        })
      }
    />
  )
}

// Why: one entry point for the link-opening settings keeps BrowserPane under its max-lines budget.
export function BrowserLinkOpeningToggles({
  settings,
  updateSettings,
  showBackground,
  showPlacement,
  showExistingTab
}: {
  settings: Pick<GlobalSettings, BrowserLinkOpeningToggleKey | 'openLinksInAppPlacement'>
  updateSettings: (updates: Partial<GlobalSettings>) => void
  showBackground: boolean
  showPlacement: boolean
  showExistingTab: boolean
}): React.JSX.Element {
  return (
    <>
      {showBackground ? (
        <BrowserLinkRoutingBackgroundSetting settings={settings} updateSettings={updateSettings} />
      ) : null}
      {showPlacement ? (
        <BrowserLinkPlacementSetting settings={settings} updateSettings={updateSettings} />
      ) : null}
      {showExistingTab ? (
        <BrowserLinkRoutingExistingTabSetting settings={settings} updateSettings={updateSettings} />
      ) : null}
    </>
  )
}
