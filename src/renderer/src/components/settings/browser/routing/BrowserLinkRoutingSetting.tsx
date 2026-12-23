import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { getBrowserPaneSettingKeywords } from '../browser-pane-search'
import { useTranslate } from '@/i18n/use-translate'

type BrowserLinkRoutingSettingProps = {
  settings: GlobalSettings
  linkRoutingDescription: string
  isMac: boolean
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function BrowserLinkRoutingSetting({
  settings,
  linkRoutingDescription,
  isMac,
  updateSettings
}: BrowserLinkRoutingSettingProps): React.JSX.Element {
  const t = useTranslate()
  const title = t('auto.components.settings.BrowserPane.7a366a05e1', 'Default browser for links')
  return (
    <SearchableSetting
      title={title}
      description={linkRoutingDescription}
      keywords={getBrowserPaneSettingKeywords('linkRouting', { isMac })}
    >
      <SettingsRow
        label={title}
        description={settings.openLinksInApp ? linkRoutingDescription : undefined}
        control={
          <SettingsSegmentedControl<'system' | 'orca'>
            ariaLabel={title}
            size="sm"
            wrap
            value={settings.openLinksInApp ? 'orca' : 'system'}
            onChange={(value) =>
              updateSettings({
                openLinksInApp: value === 'orca',
                openLinksInAppPreferencePrompted: true
              })
            }
            options={[
              { value: 'system', label: t('webLink.system', 'System browser') },
              { value: 'orca', label: t('statusBar.attention.orca', 'Orca') }
            ]}
          />
        }
      />
      {settings.openLinksInApp && (
        <SettingsSwitchRow
          label={t('webLink.ask', 'Show actions for web links in chats and items')}
          description={t(
            'webLink.modified',
            'When off, links open directly. {{shortcut}}-click opens a background tab in Orca.',
            { shortcut: isMac ? '⌘' : 'Ctrl' }
          )}
          checked={settings.showChatWebLinkActions === true}
          onChange={() =>
            updateSettings({ showChatWebLinkActions: !settings.showChatWebLinkActions })
          }
        />
      )}
    </SearchableSetting>
  )
}
