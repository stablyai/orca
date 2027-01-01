import { useFieldError } from '@/components/ui/field-error'
import { useId, type Dispatch, type SetStateAction } from 'react'
import type { TerminalQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import { MAX_QUICK_COMMAND_LABEL_LENGTH } from '#shared/terminal/quick-commands/terminal-quick-commands'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'

type TerminalQuickCommandLabelFieldProps = {
  attempted?: boolean
  label: string
  labelTooLong: boolean
  setDraft: Dispatch<SetStateAction<TerminalQuickCommand>>
}

export function TerminalQuickCommandLabelField({
  attempted,
  label,
  labelTooLong,
  setDraft
}: TerminalQuickCommandLabelFieldProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const error = useFieldError(
    labelTooLong
      ? t(
          'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.length_over_limit',
          'Too long to save.'
        )
      : !!attempted && !label.trim()
  )
  const inputId = useId()
  const lengthId = useId()
  return (
    <div className="space-y-2">
      <Label htmlFor={inputId}>
        {t(
          'auto.components.terminal.quick.commands.TerminalQuickCommandLabelField.db17f1e41e',
          'Label'
        )}
      </Label>
      <Input
        id={inputId}
        {...error.props}
        aria-describedby={
          labelTooLong
            ? `${error.props['aria-describedby']} ${lengthId}`
            : error.props['aria-describedby']
        }
        value={label}
        onChange={(event) => setDraft((current) => ({ ...current, label: event.target.value }))}
        placeholder={t(
          'auto.components.terminal.quick.commands.TerminalQuickCommandLabelField.66ea254301',
          'Start dev server'
        )}
      />
      {error.hint ? (
        <div className="flex flex-wrap items-center gap-x-2">
          {error.hint}
          {labelTooLong ? (
            <span id={lengthId} className="text-2xs text-destructive tabular-nums">
              {t(
                'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.length_count',
                '{{value0}} / {{value1}} characters',
                {
                  value0: label.trim().length.toLocaleString(intlLocale),
                  value1: MAX_QUICK_COMMAND_LABEL_LENGTH.toLocaleString(intlLocale)
                }
              )}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
