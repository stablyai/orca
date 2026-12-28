import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'

/** Whether bot and group Items open on Needs you. */
export function BotItemsDefaultRow({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const needsYouOnly = settings.botItemsNeedsYouOnly !== false
  return (
    <SettingsSwitchRow
      label={t('settings.bots.itemsNeedsYouOnly', 'Open Items with Needs you only')}
      description={t(
        'settings.bots.itemsNeedsYouOnlyDescription',
        'Applies to bots and groups. Clearing the filter shows all items until you reopen the list.'
      )}
      checked={needsYouOnly}
      onChange={() => updateSettings({ botItemsNeedsYouOnly: !needsYouOnly })}
    />
  )
}
