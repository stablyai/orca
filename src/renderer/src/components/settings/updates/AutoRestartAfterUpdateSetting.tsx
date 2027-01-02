import type React from 'react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { resolveAutoRestartAfterUpdateWhenIdle } from '#shared/updater/automatic-update-mode'
import type { AutoRestartAfterUpdateAvailability } from '#shared/updater/update-status-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import {
  getAutoRestartAfterUpdateSettingCopy,
  getAutoRestartAfterUpdateUnavailableNote
} from './automatic-updates-copy'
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
  const [availability, setAvailability] = useState<AutoRestartAfterUpdateAvailability>({
    supported: true
  })
  const { title, description } = getAutoRestartAfterUpdateSettingCopy(t)
  const unavailableNote = getAutoRestartAfterUpdateUnavailableNote(availability, t)

  useEffect(() => {
    if (isWebClientLocation() || !window.api.updater.getAutoRestartAvailability) {
      return
    }
    let cancelled = false
    void window.api.updater.getAutoRestartAvailability().then(
      (next) => {
        if (!cancelled) {
          setAvailability(next)
        }
      },
      () => {}
    )
    return () => {
      cancelled = true
    }
  }, [])

  function handleChange(next: boolean): void {
    if (!availability.supported || next === enabled) {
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
        note={
          unavailableNote ? (
            <p role="note" className="mt-1 select-text text-xs text-muted-foreground">
              {unavailableNote}
            </p>
          ) : undefined
        }
        checked={availability.supported && enabled}
        disabled={!settingsLoaded || saving || !availability.supported}
        onChange={handleChange}
      />
    </SearchableSetting>
  )
}
