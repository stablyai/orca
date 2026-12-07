import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import {
  getLinkRoutingModifierDescription,
  getLinkRoutingModifierTitle,
  linkRoutingSubRowClass
} from './browser-link-routing-copy'
import { useTranslate } from '../../../../i18n/use-translate'
import { httpLinkModeFor, usesHttpLinkMode } from '@/lib/links/preferences/http-link-mode'

type BrowserLinkRoutingModifierSettingProps = {
  settings: Pick<
    GlobalSettings,
    | 'openLinksInApp'
    | 'openLinksInAppModifierInverts'
    | 'httpLinkClickBehavior'
    | 'terminalLinkClickBehavior'
    | 'terminalLinkActionPopoverEnabled'
  >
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
  const desktopLinkMode = usesHttpLinkMode()
  const asks = desktopLinkMode && httpLinkModeFor(settings) === 'ask'
  const description = getLinkRoutingModifierDescription({ openLinksInApp, isMac, asks }, t)

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={[
        'browser',
        'links',
        'routing',
        'shift',
        'modifier',
        'invert',
        'opposite',
        // The catalog entry's description, so a search that finds it never hides this row.
        getLinkRoutingModifierDescription({ openLinksInApp: false, isMac }, t),
        isMac ? 'cmd' : 'ctrl'
      ]}
    >
      <div className={linkRoutingSubRowClass(desktopLinkMode)}>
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
