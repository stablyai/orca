import { useFieldError } from '@/components/ui/field-error'
import { useId, type Dispatch, type SetStateAction } from 'react'
import type { TerminalQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import { MAX_QUICK_COMMAND_LABEL_LENGTH } from '#shared/terminal/quick-commands/terminal-quick-commands'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'

type TerminalQuickCommandLabelFieldProps = {
  attempted?: boolean
  label: string
  setDraft: Dispatch<SetStateAction<TerminalQuickCommand>>
}

export function TerminalQuickCommandLabelField({
  attempted,
  label,
  setDraft
}: TerminalQuickCommandLabelFieldProps): React.JSX.Element {
  const t = useTranslate()
  const error = useFieldError(!!attempted && !label.trim())
  const inputId = useId()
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
        value={label}
        maxLength={MAX_QUICK_COMMAND_LABEL_LENGTH}
        onChange={(event) => setDraft((current) => ({ ...current, label: event.target.value }))}
        placeholder={t(
          'auto.components.terminal.quick.commands.TerminalQuickCommandLabelField.66ea254301',
          'Start dev server'
        )}
      />
      {error.hint}
    </div>
  )
}
