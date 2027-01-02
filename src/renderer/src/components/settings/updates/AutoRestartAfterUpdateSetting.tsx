import type React from 'react'
import { useState } from 'react'
import { toast } from 'sonner'
import { resolveAutoRestartAfterUpdateWhenIdle } from '#shared/updater/automatic-update-mode'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getAutoRestartAfterUpdateSettingCopy } from './automatic-updates-copy'
import { getAutoRestartAfterUpdateSearchEntry } from './updates-search'

export function AutoRestartAfterUpdateSetting({
  forceVisible = false
}: { forceVisible?: boolean } = {}): React.JSX.Element {
  const t = useTranslate()
  const enabled = useAppStoreKey('settings', (settings) =>
    resolveAutoRestartAfterUpdateWhenIdle(settings)
  )
  const settingsLoaded = useAppStoreKey('settings', (settings) => settings !== null)
  const [saving, setSaving] = useState(false)
  const { title, description } = getAutoRestartAfterUpdateSettingCopy(t)

  function handleChange(next: boolean): void {
    if (next === enabled) {
      return
    }
    setSaving(true)
    void appStoreActions
      .updateSettingsOrThrow({ autoRestartAfterUpdateWhenIdle: next })
      .catch(() => {
        toast.error(t('settings.automaticUpdates.saveFailed', 'Could not save automatic updates.'))
      })
      .finally(() => setSaving(false))
  }

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getAutoRestartAfterUpdateSearchEntry().keywords}
      forceVisible={forceVisible}
    >
      <SettingsSwitchRow
        label={title}
        description={description}
        checked={enabled}
        disabled={!settingsLoaded || saving}
        onChange={handleChange}
      />
    </SearchableSetting>
  )
}
