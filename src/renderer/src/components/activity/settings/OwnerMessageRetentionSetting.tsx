import React from 'react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  OWNER_MESSAGE_RETENTION_DAY_CHOICES,
  ownerMessageRetentionDays
} from '#shared/owner-messages/owner-message'
import { SettingsRow } from '../../settings/form-controls/SettingsFormControls'

const NEVER = 'never'

/** How long the Activity archive keeps agent messages on this computer. */
export function OwnerMessageRetentionSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const days = ownerMessageRetentionDays(settings.ownerMessageArchiveRetentionDays)
  const title = t(
    'components.activity.settings.messageRetentionTitle',
    'Delete archived agent messages after'
  )
  return (
    <SettingsRow
      label={title}
      description={t(
        'components.activity.settings.messageRetentionDescription',
        'Cleared and taken back messages leave the Activity archive after this long. Agents and their chats are not affected.'
      )}
      control={
        <Select
          value={days === null ? NEVER : String(days)}
          onValueChange={(value) =>
            void updateSettings({
              ownerMessageArchiveRetentionDays: value === NEVER ? null : Number(value)
            })
          }
        >
          <SelectTrigger size="sm" className="w-36" aria-label={title}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {OWNER_MESSAGE_RETENTION_DAY_CHOICES.map((choice) => (
              <SelectItem key={choice} value={String(choice)}>
                {t('components.activity.settings.messageRetentionDays', '{{count}} days', {
                  count: choice,
                  defaultValue_one: '{{count}} day'
                })}
              </SelectItem>
            ))}
            <SelectItem value={NEVER}>
              {t('components.activity.settings.messageRetentionNever', 'Never')}
            </SelectItem>
          </SelectContent>
        </Select>
      }
    />
  )
}
