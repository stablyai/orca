import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import {
  getLinkRoutingModifierDescription,
  getLinkRoutingModifierTitle
} from './browser-link-routing-copy'
import { getBrowserPaneSettingKeywords } from '../browser-pane-search'
import { useTranslate } from '../../../../i18n/use-translate'
import { useConfiguredExternalBrowserName } from './use-configured-external-browser'

type BrowserLinkRoutingModifierSettingProps = {
  settings: Pick<GlobalSettings, 'openLinksInApp' | 'openLinksInAppModifierInverts'>
  isMac: boolean
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function BrowserLinkRoutingModifierSetting({
  settings,
  isMac,
  updateSettings
}: BrowserLinkRoutingModifierSettingProps): React.JSX.Element {
  const t = useTranslate()
  const externalBrowserName = useConfiguredExternalBrowserName()
  const openLinksInApp = settings.openLinksInApp === true
  const title = getLinkRoutingModifierTitle(openLinksInApp, t, externalBrowserName)
  const description = getLinkRoutingModifierDescription(
    { openLinksInApp, isMac, externalBrowserName },
    t
  )

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getBrowserPaneSettingKeywords('linkRoutingModifier', { isMac })}
    >
      <div className="ml-4 border-l border-border pl-4">
        <SettingsSwitchRow
          label={title}
          description={description}
          checked={settings.openLinksInAppModifierInverts === true}
          onChange={() =>
            updateSettings({
              openLinksInAppModifierInverts: settings.openLinksInAppModifierInverts !== true
            })
          }
        />
      </div>
    </SearchableSetting>
  )
}
