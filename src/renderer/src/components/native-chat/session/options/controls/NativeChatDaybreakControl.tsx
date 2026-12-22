import { useId } from 'react'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'

export function NativeChatDaybreakControl({
  options,
  pending,
  onSet
}: {
  options: readonly SessionOptionDescriptor[]
  pending: boolean
  onSet: (descriptor: SessionOptionDescriptor, value: SessionOptionValue) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const hint = useId()
  const program = options.find((option) => option.id === 'cyberAccessProgram')
  if (!program) {
    return null
  }
  return (
    <label className="flex shrink-0 items-center justify-between gap-3 border-t border-border px-2.5 py-2 text-xs">
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium text-foreground">{program.label}</span>
        <span id={hint} className="text-muted-foreground">
          {program.settable
            ? t(
                'components.native-chat.daybreak.nextTurns',
                'Access is checked before each new turn'
              )
            : t(
                'components.native-chat.daybreak.unavailable',
                'Unavailable for this model or account'
              )}
        </span>
      </span>
      <Switch
        aria-label={program.label}
        aria-describedby={hint}
        checked={program.settable && program.kind.currentValue === 'daybreakBlue'}
        disabled={pending || !program.settable}
        onCheckedChange={(on) => onSet(program, on ? 'daybreakBlue' : 'standard')}
      />
    </label>
  )
}
