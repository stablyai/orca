import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  clearNativeChatPickerUses,
  latestNativeChatPickerUses,
  refreshNativeChatPickerUses
} from '@/components/native-chat/composer/pickers/native-chat-picker-uses-client'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { errorMessage } from '#shared/errors/error-message'
import {
  DEFAULT_NATIVE_CHAT_PICKER_MOST_USED,
  MAX_NATIVE_CHAT_PICKER_MOST_USED,
  MIN_NATIVE_CHAT_PICKER_MOST_USED,
  nativeChatPickerMostUsedCount
} from '#shared/native-chat/settings/native-chat-appearance-settings'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { Button } from '../../ui/button'
import { NumberField, SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'

export function ChatPickerMostUsedSetting({
  settings,
  title,
  description
}: {
  settings: GlobalSettings
  title: string
  description: string
}): React.JSX.Element {
  const t = useTranslate()
  const [clearing, setClearing] = useState(false)
  const [hasCounts, setHasCounts] = useState(false)
  const [failedSaves, setFailedSaves] = useState(0)
  const enabled = settings.nativeChatPickerMostUsed === true

  useEffect(() => {
    let closed = false
    void refreshNativeChatPickerUses().then(() => {
      if (!closed) {
        setHasCounts(latestNativeChatPickerUses().uses.length > 0)
      }
    })
    return () => {
      closed = true
    }
  }, [enabled])

  // A paired browser's change needs the computer's answer.
  const save = async (updates: Partial<GlobalSettings>): Promise<void> => {
    try {
      await appStoreActions.updateSettingsOrThrow(updates)
    } catch (error) {
      setFailedSaves((count) => count + 1)
      toast.error(
        t('components.settings.nativeChat.mostUsedSaveFailed', "Couldn't save this setting"),
        { description: errorMessage(error) }
      )
    }
  }

  const clear = async (): Promise<void> => {
    setClearing(true)
    try {
      await clearNativeChatPickerUses()
      setHasCounts(false)
      toast.success(t('components.settings.nativeChat.mostUsedCleared', 'Usage counts cleared'))
    } catch (error) {
      toast.error(
        t('components.settings.nativeChat.mostUsedClearFailed', "Couldn't clear usage counts"),
        { description: errorMessage(error) }
      )
    }
    setClearing(false)
  }

  return (
    <div>
      <SettingsSwitchRow
        label={title}
        description={description}
        checked={enabled}
        ariaLabel={title}
        onChange={() => void save({ nativeChatPickerMostUsed: !enabled })}
      />
      {enabled || hasCounts ? (
        <div className="ml-2 border-l border-border/60 pl-4">
          {enabled ? (
            <NumberField
              // Drops the refused number the field still shows.
              key={failedSaves}
              label={t('components.settings.nativeChat.mostUsedCountTitle', 'Rows to show')}
              description={t(
                'components.settings.nativeChat.mostUsedCountCopy',
                'How many rows the Top section can hold, from 1 to 10.'
              )}
              value={nativeChatPickerMostUsedCount(settings)}
              defaultValue={DEFAULT_NATIVE_CHAT_PICKER_MOST_USED}
              min={MIN_NATIVE_CHAT_PICKER_MOST_USED}
              max={MAX_NATIVE_CHAT_PICKER_MOST_USED}
              integer
              onChange={(count) => void save({ nativeChatPickerMostUsedCount: count })}
            />
          ) : null}
          <SettingsRow
            label={t('components.settings.nativeChat.mostUsedClearTitle', 'Usage counts')}
            description={t(
              'components.settings.nativeChat.mostUsedClearCopy',
              'Orca counts commands and skills only while this is on, and keeps the counts on this computer.'
            )}
            control={
              <Button variant="outline" size="sm" disabled={clearing} onClick={() => void clear()}>
                {t('components.settings.nativeChat.mostUsedClear', 'Clear')}
              </Button>
            }
          />
        </div>
      ) : null}
    </div>
  )
}
