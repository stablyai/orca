import type React from 'react'
import { useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import type { OpenInApplication } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { cn } from '@/lib/class-names'
import { getOpenInAppPreset, OpenInApplicationIcon } from '@/lib/files/os-open/open-in-app-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'

export function OpenInMenuRow({
  fieldId,
  application,
  editing,
  onEditToggle,
  onRemove,
  onChange,
  onCommit
}: {
  fieldId: string
  application: OpenInApplication
  editing: boolean
  onEditToggle: () => void
  onRemove: () => void
  onChange: (updates: Pick<OpenInApplication, 'label' | 'command'>) => void
  onCommit: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [attempted, setAttempted] = useState(false)
  const preset = getOpenInAppPreset(application)
  const isPreset =
    preset !== null &&
    (application.id === preset.id ||
      application.label.trim().toLowerCase() === preset.label.toLowerCase())

  const missingField = !application.label.trim()
    ? 'label'
    : !application.command.trim()
      ? 'command'
      : null
  const focusMissingField = () => {
    setAttempted(true)
    document.getElementById(`${fieldId}-${missingField}`)?.focus()
  }
  const handleEnter = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || isImeCompositionKeyDown(event)) {
      return
    }
    event.preventDefault()
    if (missingField) {
      focusMissingField()
    } else {
      event.currentTarget.blur()
    }
  }

  return (
    <div className="@container/open-in py-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border/50 bg-background/50">
          <OpenInApplicationIcon application={application} size={16} />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium wrap-anywhere">
              {application.label.trim() ||
                t('auto.components.settings.OpenInMenuSetting.f79084947b', 'New app')}
            </span>
          </div>
          <div className="mt-1 truncate font-mono text-2xs text-muted-foreground">
            {application.command.trim() ||
              t('auto.components.settings.OpenInMenuSetting.3743ed080c', 'Set command')}
          </div>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant={editing ? 'ghost' : 'ghost-muted'}
            size="icon-toolbar"
            onClick={missingField ? focusMissingField : onEditToggle}
            title={
              editing
                ? t('auto.components.settings.OpenInMenuSetting.494ed535cd', 'Collapse app details')
                : t('auto.components.settings.OpenInMenuSetting.af7d1c3656', 'Edit app')
            }
            aria-label={
              editing
                ? t('auto.components.settings.OpenInMenuSetting.494ed535cd', 'Collapse app details')
                : t('auto.components.settings.OpenInMenuSetting.af7d1c3656', 'Edit app')
            }
            aria-expanded={editing}
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost-muted-destructive"
            size="icon-toolbar"
            onClick={onRemove}
            title={t('auto.components.settings.OpenInMenuSetting.a261931d29', 'Remove app')}
            aria-label={t('auto.components.settings.OpenInMenuSetting.a261931d29', 'Remove app')}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>

      {editing && (
        <div
          className={cn(
            'mt-3 grid grid-cols-1 gap-3 @min-[320px]/open-in:pl-10',
            !isPreset && '@min-[448px]/open-in:grid-cols-2'
          )}
          onBlur={(event) => {
            if (event.currentTarget.contains(event.relatedTarget)) {
              return
            }
            setAttempted(!!missingField)
            onCommit()
          }}
        >
          {!isPreset && (
            <div className="space-y-1">
              <Label htmlFor={`${fieldId}-label`} variant="settings">
                {t('auto.components.settings.OpenInMenuSetting.e1fc0085c6', 'Menu label')}
              </Label>
              <Input
                id={`${fieldId}-label`}
                aria-invalid={attempted && missingField === 'label'}
                aria-describedby={
                  attempted && missingField === 'label' ? `${fieldId}-error` : undefined
                }
                value={application.label}
                placeholder={t('auto.components.settings.OpenInMenuSetting.3ebe650f74', 'App name')}
                onChange={(event) =>
                  onChange({ label: event.target.value, command: application.command })
                }
                onKeyDown={handleEnter}
              />
              {attempted && missingField === 'label' && (
                <p id={`${fieldId}-error`} role="alert" className="text-xs text-destructive">
                  {t('settings.openIn.labelRequired', 'Enter a menu label to save this app.')}
                </p>
              )}
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor={`${fieldId}-command`} variant="settings">
              {t('auto.components.settings.OpenInMenuSetting.ba1422ee07', 'Terminal command')}
            </Label>
            <Input
              id={`${fieldId}-command`}
              aria-invalid={attempted && missingField === 'command'}
              aria-describedby={`${fieldId}-command-help`}
              value={application.command}
              placeholder={t('auto.components.settings.OpenInMenuSetting.810ef39b56', 'cursor')}
              spellCheck={false}
              variant="code"
              onChange={(event) =>
                onChange({ label: application.label, command: event.target.value })
              }
              onKeyDown={handleEnter}
            />
            <p
              id={`${fieldId}-command-help`}
              role={attempted && missingField === 'command' ? 'alert' : undefined}
              className={
                attempted && missingField === 'command'
                  ? 'text-xs text-destructive'
                  : 'text-2xs text-muted-foreground'
              }
            >
              {attempted && missingField === 'command'
                ? t('settings.openIn.commandRequired', 'Enter a terminal command to save this app.')
                : t(
                    'auto.components.settings.OpenInMenuSetting.eb55b87570',
                    'Command to open this app from a terminal.'
                  )}
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
