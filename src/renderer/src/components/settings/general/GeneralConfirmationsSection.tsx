import { useId } from 'react'
import type { SettingsSearchEntry } from '../search/settings-search'
import { getHoldQuitEntries } from './general-hold-quit-search'
import { getGeneralConfirmationSearchEntries } from './general-confirmations-search'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { isHoldQuitMode, normalizeHoldQuitMode } from '../../../../../shared/mac-hold-quit'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { matchesSettingsSearch } from '../search/settings-search'

export function GeneralConfirmationsSection({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const holdQuitLabelId = useId()
  const holdQuitDescriptionId = useId()
  const query = useAppStoreKey('settingsSearchQuery')
  const entries = getGeneralConfirmationSearchEntries()
  const holdQuitEntries = getHoldQuitEntries().filter((entry) =>
    matchesSettingsSearch(query, entry)
  )
  const holdQuitMode = normalizeHoldQuitMode(settings.holdQuitWhileAgentsWork)
  const rows: (SettingsSearchEntry & { id?: string; checked: boolean; onChange: () => void })[] = [
    {
      ...entries.pinned,
      checked: settings.confirmClosePinnedTab ?? true,
      onChange: () =>
        updateSettings({ confirmClosePinnedTab: !(settings.confirmClosePinnedTab ?? true) })
    },
    {
      ...entries.running,
      checked: !settings.skipCloseTerminalWithRunningProcessConfirm,
      onChange: () =>
        updateSettings({
          skipCloseTerminalWithRunningProcessConfirm:
            !settings.skipCloseTerminalWithRunningProcessConfirm
        })
    },
    {
      ...entries.workspace,
      checked: !settings.skipDeleteWorktreeConfirm,
      onChange: () =>
        updateSettings({ skipDeleteWorktreeConfirm: !settings.skipDeleteWorktreeConfirm })
    },
    {
      ...entries.thread,
      checked: !settings.skipDeleteThreadConfirm,
      onChange: () => updateSettings({ skipDeleteThreadConfirm: !settings.skipDeleteThreadConfirm })
    },
    {
      ...entries.automation,
      checked: !settings.skipDeleteAutomationConfirm,
      onChange: () =>
        updateSettings({ skipDeleteAutomationConfirm: !settings.skipDeleteAutomationConfirm })
    },
    {
      ...entries.chat,
      checked: !settings.skipDeleteChatConfirm,
      onChange: () => updateSettings({ skipDeleteChatConfirm: !settings.skipDeleteChatConfirm })
    },
    {
      ...entries.artifact,
      checked: !settings.skipDeleteArtifactConfirm,
      onChange: () =>
        updateSettings({ skipDeleteArtifactConfirm: !settings.skipDeleteArtifactConfirm })
    },
    {
      ...entries.phone,
      checked: !settings.skipRemovePhoneConfirm,
      onChange: () => updateSettings({ skipRemovePhoneConfirm: !settings.skipRemovePhoneConfirm })
    }
  ].filter((row) => matchesSettingsSearch(query, row))
  if (holdQuitEntries.length === 0 && rows.length === 0) {
    return null
  }
  return (
    <SettingsGroup title={t('settings.general.confirmations.title', 'Confirmations')}>
      {holdQuitEntries.map((entry) => (
        <SearchableSetting
          key={entry.title}
          title={entry.title}
          description={entry.description}
          keywords={entry.keywords}
        >
          <SettingsRow
            label={entry.title}
            labelId={holdQuitLabelId}
            description={entry.description}
            descriptionId={holdQuitDescriptionId}
            control={
              <Select
                value={holdQuitMode}
                onValueChange={(value) => {
                  if (isHoldQuitMode(value)) {
                    updateSettings({ holdQuitWhileAgentsWork: value })
                  }
                }}
              >
                <SelectTrigger
                  aria-labelledby={holdQuitLabelId}
                  aria-describedby={holdQuitDescriptionId}
                  className="min-w-44 max-w-full"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="off">
                    {t('settings.appearance.holdQuit.option.off', 'Off')}
                  </SelectItem>
                  <SelectItem value="while-working">
                    {t(
                      'settings.appearance.holdQuit.option.whileWorking',
                      'While agents are working'
                    )}
                  </SelectItem>
                  <SelectItem value="always">
                    {t('settings.appearance.holdQuit.option.always', 'Always')}
                  </SelectItem>
                </SelectContent>
              </Select>
            }
          />
        </SearchableSetting>
      ))}
      {rows.map((row) => (
        <SearchableSetting
          key={row.id ?? row.title}
          id={row.id}
          title={row.title}
          description={row.description}
          keywords={row.keywords}
        >
          <SettingsSwitchRow
            label={row.title}
            description={row.description}
            checked={row.checked}
            onChange={row.onChange}
          />
        </SearchableSetting>
      ))}
    </SettingsGroup>
  )
}
