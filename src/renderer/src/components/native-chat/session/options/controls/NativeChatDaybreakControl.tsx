import { DaybreakIcon } from '@/components/agent/icons/DaybreakIcon'
import { Toggle } from '@/components/ui/toggle'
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
    : enabled
      ? t('components.native-chat.daybreak.on', 'Daybreak Blue is on')
      : t('components.native-chat.daybreak.off', 'Daybreak Blue is off')

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Toggle
          aria-label={program.label}
          aria-disabled={disabled || undefined}
          pressed={enabled}
          size="icon-toolbar-compact"
          variant="segmented"
          className="aria-disabled:opacity-50 aria-pressed:bg-foreground/12 aria-pressed:text-foreground"
          onPressedChange={(on) => {
            if (!disabled) {
              onSet(program, on ? 'daybreakBlue' : 'standard')
            }
          }}
        >
          <DaybreakIcon aria-hidden />
        </Toggle>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {hint}
      </TooltipContent>
    </Tooltip>
  )
}
