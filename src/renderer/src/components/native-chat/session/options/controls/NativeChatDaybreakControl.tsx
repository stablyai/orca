import { DaybreakIcon } from '@/components/agent/icons/DaybreakIcon'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'

export function NativeChatDaybreakControl({
  program,
  pending,
  onSet
}: {
  program: SessionOptionDescriptor
  pending: boolean
  onSet: (descriptor: SessionOptionDescriptor, value: SessionOptionValue) => void
}): React.JSX.Element {
  const t = useTranslate()
  const enabled = program.settable && program.kind.currentValue === 'daybreakBlue'
  const disabled = pending || !program.settable
  const hint = !program.settable
    ? t(
        'components.native-chat.daybreak.unavailable',
        'Daybreak Blue is unavailable for this model or account'
      )
    : enabled && program.valueSource === 'unknown'
      ? t(
          'components.native-chat.daybreak.unverified',
          'Daybreak Blue is unverified. Click to turn it off.'
        )
      : enabled
        ? t('components.native-chat.daybreak.on', 'Daybreak Blue is on')
        : t('components.native-chat.daybreak.off', 'Daybreak Blue is off')

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          aria-label={program.label}
          aria-disabled={disabled || undefined}
          aria-pressed={enabled}
          size="icon-xs"
          variant="muted-field-icon"
          onClick={() => {
            if (!disabled) {
              onSet(program, enabled ? 'standard' : 'daybreakBlue')
            }
          }}
        >
          <DaybreakIcon className="size-4" aria-hidden />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {hint}
      </TooltipContent>
    </Tooltip>
  )
}
