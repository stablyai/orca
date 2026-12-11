import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { BrowserLinkPlacement } from '../../../../../../shared/browser/navigation/browser-link-opening-settings'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsRow, SettingsSegmentedControl } from '../../form-controls/SettingsFormControls'
import { getLinkPlacementSearchEntry } from './browser-link-routing-copy'
import { useTranslate } from '../../../../i18n/use-translate'

type BrowserLinkPlacementSettingProps = {
  settings: Pick<GlobalSettings, 'openLinksInAppPlacement'>
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function BrowserLinkPlacementSetting({
  settings,
  updateSettings
}: BrowserLinkPlacementSettingProps): React.JSX.Element {
  const t = useTranslate()
  const entry = getLinkPlacementSearchEntry(t)

  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
    >
      <div className="ml-4 border-l border-border pl-4">
        <SettingsRow
          label={entry.title}
          description={entry.description}
          control={
            <SettingsSegmentedControl<BrowserLinkPlacement>
              value={settings.openLinksInAppPlacement ?? 'beside-source'}
              onChange={(value) => updateSettings({ openLinksInAppPlacement: value })}
              ariaLabel={entry.title}
              size="sm"
              options={[
                {
                  value: 'beside-source',
                  label: t(
                    'auto.components.settings.BrowserLinkPlacementSetting.besideSource',
                    'Beside source'
                  )
                },
                {
                  value: 'current-group',
                  label: t(
                    'auto.components.settings.BrowserLinkPlacementSetting.currentGroup',
                    'Current group'
                  )
                }
              ]}
            />
          }
        />
      </div>
    </SearchableSetting>
  )
}
