import { useState } from 'react'
import type { GlobalShortcutStatus } from '../../../../../shared/global-shortcuts/global-shortcut-status'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Switch } from '../../ui/switch'
import { SettingsRow } from '../form-controls/SettingsFormControls'

type DesktopShortcutSettingRowProps = {
  id?: string
  label: string
  /** Shown while the desktop doesn't own the shortcut. */
  description: string
  checked: boolean
  disabled: boolean
  onCheckedChange: (checked: boolean) => void
  /** From useGlobalShortcutStatus; null while off or loading. */
  status: GlobalShortcutStatus | null
}

function statusDescription(
  status: GlobalShortcutStatus | null,
  fallback: string,
  t: Translate
): string {
  if (status?.state === 'registering') {
    return t(
      'components.settings.desktopShortcut.registering',
      'Waiting for the desktop to confirm the shortcut…'
    )
  }
  if (status?.state === 'registered' && status.trigger) {
    return t('components.settings.desktopShortcut.listening', 'The desktop listens for {{keys}}.', {
      keys: status.trigger
    })
  }
  return fallback
}

function statusError(status: GlobalShortcutStatus | null, t: Translate): string | null {
  switch (status?.state) {
    case 'registered':
      return status.trigger
        ? null
        : t(
            'components.settings.desktopShortcut.noKey',
            'The desktop has no key for this shortcut. Set one in the desktop’s shortcut settings.'
          )
    case 'no-portal':
      return t(
        'components.settings.desktopShortcut.noPortal',
        'Not available: the desktop offers no global shortcuts (xdg-desktop-portal GlobalShortcuts).'
      )
    case 'declined':
      return t(
        'components.settings.desktopShortcut.declined',
        'The desktop didn’t accept the shortcut. Turn this off and on to ask again.'
      )
    case 'failed':
      return t(
        'components.settings.desktopShortcut.failed',
        'Couldn’t register the shortcut with the desktop. Turn this off and on to try again.'
      )
    default:
      return null
  }
}

/** A switch that hands one shortcut to the desktop, with the key the desktop reports and how to change it. */
export function DesktopShortcutSettingRow({
  id,
  label,
  description,
  checked,
  disabled,
  onCheckedChange,
  status
}: DesktopShortcutSettingRowProps): React.JSX.Element {
  const t = useTranslate()
  const [configureFailed, setConfigureFailed] = useState(false)
  const errors = [
    statusError(status, t),
    configureFailed
      ? t(
          'components.settings.desktopShortcut.configureFailed',
          'Couldn’t open the desktop’s shortcut settings.'
        )
      : null
  ].filter((error): error is string => error !== null)
  const canConfigure = checked && status?.state === 'registered' && status.canConfigure
  const configure = (): void => {
    setConfigureFailed(false)
    void window.api.ui
      .configureGlobalShortcuts()
      .catch(() => false)
      .then((opened) => setConfigureFailed(!opened))
  }

  // A persistent polite region, so waiting and registered are announced; errors below stay alerts.
  const liveDescription = (
    <span aria-live="polite">
      {checked ? statusDescription(status, description, t) : description}
    </span>
  )

  return (
    <SettingsRow
      id={id}
      label={label}
      description={liveDescription}
      note={
        checked && (errors.length > 0 || canConfigure) ? (
          <div className="space-y-1.5 pt-1">
            {errors.map((error) => (
              <p key={error} role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ))}
            {canConfigure ? (
              <Button variant="outline" size="xs" onClick={configure}>
                {t(
                  'components.settings.desktopShortcut.openSettings',
                  'Open desktop shortcut settings'
                )}
              </Button>
            ) : null}
          </div>
        ) : null
      }
      control={
        <Switch
          checked={checked}
          aria-label={label}
          disabled={disabled}
          onCheckedChange={onCheckedChange}
        />
      }
    />
  )
}
