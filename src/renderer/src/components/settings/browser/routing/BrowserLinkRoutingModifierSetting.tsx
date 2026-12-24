import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import {
  getLinkRoutingModifierDescription,
  getLinkRoutingModifierTitle
} from './browser-link-routing-copy'
import { getBrowserPaneSettingKeywords } from '../browser-pane-search'
import { useTranslate } from '../../../../i18n/use-translate'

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
  const openLinksInApp = settings.openLinksInApp === true
  const title = getLinkRoutingModifierTitle(openLinksInApp, t)
  const description = getLinkRoutingModifierDescription({ openLinksInApp, isMac }, t)

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getBrowserPaneSettingKeywords('linkRoutingModifier', { isMac })}
    >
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
    </SearchableSetting>
  )
}
