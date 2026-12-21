import { useEffect, useId, useState } from 'react'
import { Smartphone } from 'lucide-react'
import {
  isMobilePushMode,
  resolveSavedMobilePushMode,
  type MobilePushMode
} from '../../../../../shared/notifications/notification-settings-types'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { useTranslate } from '@/i18n/use-translate'

type MobilePushModeSettingProps = {
  /** The saved value; an unrecognized one shows as Off, as the push service reads it. */
  value: string | undefined
  onChange: (mode: MobilePushMode) => void
}

/** Phone push content sent by this computer; `ORCA_MOBILE_PUSH_MODE` makes it read-only. */
export function MobilePushModeSetting({
  value,
  onChange
}: MobilePushModeSettingProps): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()
  // Until main answers, a choice here could be silently overridden by the environment.
  const [overrideState, setOverrideState] = useState<{
    checked: boolean
    override: MobilePushMode | null
  }>(() => ({
    checked: !window.api.notifications.getMobilePushModeOverride,
    override: null
  }))
  const { checked, override } = overrideState

  useEffect(() => {
    let cancelled = false
    const settle = (mode: unknown): void => {
      if (!cancelled) {
        setOverrideState({ checked: true, override: isMobilePushMode(mode) ? mode : null })
      }
    }
    void window.api.notifications
      .getMobilePushModeOverride?.()
      .then(settle)
      .catch(() => settle(null))
    return () => {
      cancelled = true
    }
  }, [])

  const effectiveMode = override ?? resolveSavedMobilePushMode(value)
  const options: { value: MobilePushMode; label: string }[] = [
    { value: 'full', label: t('settings.notifications.mobilePushMode.full', 'Full') },
    { value: 'redacted', label: t('settings.notifications.mobilePushMode.redacted', 'Redacted') },
    { value: 'disabled', label: t('settings.notifications.mobilePushMode.disabled', 'Off') }
  ]

  return (
    <div data-settings-row="" className="space-y-2 py-2">
      <div className="space-y-0.5">
        <div className="flex items-center gap-2">
          <Smartphone className="size-4" />
          <Label id={labelId}>
            {t('settings.notifications.mobilePushMode.label', 'Phone push content')}
          </Label>
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.notifications.mobilePushMode.description',
            'What this computer sends to paired phones. Redacted sends a generic alert without project names, paths or agent output. Off sends no pushes.'
          )}
        </p>
        {override ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.notifications.mobilePushMode.envOverride',
              'Set by ORCA_MOBILE_PUSH_MODE on this computer. Remove the variable and restart Orca to choose here.'
            )}
          </p>
        ) : null}
      </div>
      <Select
        value={effectiveMode}
        disabled={!checked || override !== null}
        onValueChange={(next) => {
          if (isMobilePushMode(next)) {
            onChange(next)
          }
        }}
      >
        <SelectTrigger className="w-full max-w-[360px]" size="sm" aria-labelledby={labelId}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="start" className="w-[--radix-select-trigger-width]">
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
