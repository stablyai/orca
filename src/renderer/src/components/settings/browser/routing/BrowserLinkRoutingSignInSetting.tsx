import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { getLinkRoutingSignInSearchEntry } from './browser-link-routing-copy'
import { useTranslate } from '../../../../i18n/use-translate'

type BrowserLinkRoutingSignInSettingProps = {
  settings: Pick<GlobalSettings, 'openSignInLinksInApp'>
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function BrowserLinkRoutingSignInSetting({
  settings,
  updateSettings
}: BrowserLinkRoutingSignInSettingProps): React.JSX.Element {
  const t = useTranslate()
  const entry = getLinkRoutingSignInSearchEntry(t)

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
          checked={settings.openSignInLinksInApp === true}
          onChange={() =>
            updateSettings({
              openSignInLinksInApp: settings.openSignInLinksInApp !== true
            })
          }
        />
      </div>
    </SearchableSetting>
  )
}
