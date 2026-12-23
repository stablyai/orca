import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { SettingsGroupNestedRows } from '../../section-layout/SettingsGroup'
import { BrowserLinkRoutingSetting } from './BrowserLinkRoutingSetting'
import { BrowserLinkRoutingModifierSetting } from './BrowserLinkRoutingModifierSetting'
import { BrowserLinkRoutingBackgroundSetting } from './BrowserLinkRoutingBackgroundSetting'
import { BrowserLinkPlacementSetting } from './BrowserLinkPlacementSetting'

type BrowserLinkRoutingGroupProps = {
  settings: GlobalSettings
  linkRoutingDescription: string
  isMac: boolean
  updateSettings: (updates: Partial<GlobalSettings>) => void
  showLinkRouting: boolean
  showModifier: boolean
  showBackground: boolean
  showPlacement: boolean
}

// One row for the group, so its sub-settings sit under Link routing with no rules between them.
export function BrowserLinkRoutingGroup({
  settings,
  linkRoutingDescription,
  isMac,
  updateSettings,
  showLinkRouting,
  showModifier,
  showBackground,
  showPlacement
}: BrowserLinkRoutingGroupProps): React.JSX.Element | null {
  const showNested = showModifier || showBackground || showPlacement
  if (!showLinkRouting && !showNested) {
    return null
  }
  return (
    <div data-settings-row="">
      {showLinkRouting ? (
        <BrowserLinkRoutingSetting
          settings={settings}
          linkRoutingDescription={linkRoutingDescription}
          isMac={isMac}
          updateSettings={updateSettings}
        />
      ) : null}
      {showNested ? (
        <SettingsGroupNestedRows>
          {showModifier ? (
            <BrowserLinkRoutingModifierSetting
              settings={settings}
              isMac={isMac}
              updateSettings={updateSettings}
            />
          ) : null}
          {showBackground ? (
            <BrowserLinkRoutingBackgroundSetting
              settings={settings}
              updateSettings={updateSettings}
            />
          ) : null}
          {showPlacement ? (
            <BrowserLinkPlacementSetting settings={settings} updateSettings={updateSettings} />
          ) : null}
        </SettingsGroupNestedRows>
      ) : null}
    </div>
  )
}
