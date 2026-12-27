import { useId } from 'react'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  DEFAULT_EXEC_CHANNEL_TIMEOUT_SECONDS,
  EXEC_CHANNEL_TIMEOUT_CHOICES,
  sshExecChannelTimeoutOverride
} from '#shared/remote-runtime/ssh/ssh-exec-channel-timeout'

export function SshExecChannelTimeoutField({
  value,
  disabled,
  onChange
}: {
  value?: number
  disabled: boolean
  onChange: (seconds: number | undefined) => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const helpId = `${id}-help`
  return (
    <div className="flex items-start justify-between gap-4 py-1 text-xs">
      <div className="min-w-0 flex-1 space-y-0.5">
        <Label htmlFor={id}>
          {t(
            'auto.components.settings.SshTargetForm.execChannelTimeout',
            'Command channel timeout (seconds)'
          )}
        </Label>
        <p className="text-muted-foreground" id={helpId}>
          {t(
            'auto.components.settings.SshTargetForm.execChannelTimeoutHelp',
            'Built-in SSH waits {{seconds}} seconds by default for the host to accept a command. Running commands keep their own time limits.',
            { seconds: DEFAULT_EXEC_CHANNEL_TIMEOUT_SECONDS }
          )}
        </p>
      </div>
      <Select
        value={String(value ?? DEFAULT_EXEC_CHANNEL_TIMEOUT_SECONDS)}
        disabled={disabled}
        onValueChange={(next) => onChange(sshExecChannelTimeoutOverride(Number(next)))}
      >
        <SelectTrigger id={id} size="xs" className="w-20" aria-describedby={helpId}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {EXEC_CHANNEL_TIMEOUT_CHOICES.map((seconds) => (
            <SelectItem key={seconds} value={String(seconds)}>
              {seconds}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
