import { ChevronDown, Layers } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type {
  SessionOptionDescriptor,
  SessionOptionSelectChoice,
  SessionOptionsSurface
} from '../../../../../../shared/native-chat/input/native-chat-session-options'
import { runSessionOptionSurfaceCall } from '../../session/options/controls/native-chat-session-option-surface-call'
import { useNativeChatViewGuard } from '../../pane/ownership/native-chat-view-memory'
import { useNativeChatPickerFocusReturn } from '../focus/native-chat-picker-focus-return'

/** The modes the running agent lists itself; agents that list none keep the Plan chip. */
export function useNativeChatAgentModes({
  surface,
  snapshot,
  focusComposer
}: {
  surface: SessionOptionsSurface | null
  snapshot: readonly SessionOptionDescriptor[]
  focusComposer?: () => void
}) {
  // Kept with the chat tab: a view released while a mode is being set returns still showing it.
  const [pending, setPending] = useNativeChatViewGuard<string | null>('agent-mode-pick', null)
  const descriptor = snapshot.find((entry) => entry.id === 'interactionMode')
  if (!surface || !descriptor?.agentListedChoices || descriptor.kind.type !== 'select') {
    return null
  }
  const current = pending ?? descriptor.kind.currentValue ?? 'default'
  return {
    choices: descriptor.kind.choices,
    current,
    disabled: !descriptor.settable || pending !== null,
    focusComposer,
    select: (value: string): void => {
      // A shown mode the chat has not saved is only the agent's report, so picking it saves it.
      const saved = descriptor.valueSource === 'applied' || descriptor.valueSource === 'dispatched'
      if (!saved || value !== descriptor.kind.currentValue) {
        runSessionOptionSurfaceCall(value, setPending, () =>
          surface.setOption('interactionMode', value)
        )
      }
    }
  }
}

function choiceLabel(choices: readonly SessionOptionSelectChoice[], value: string): string {
  return choices.find((choice) => choice.value === value)?.label ?? value
}

export function NativeChatComposerAgentModePicker({
  control,
  onSelected
}: {
  control: ReturnType<typeof useNativeChatAgentModes>
  onSelected?: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { triggerRef, notePick, onInteractOutside, onCloseAutoFocus } =
    useNativeChatPickerFocusReturn(control?.focusComposer)
  if (!control) {
    return null
  }
  const title = t('components.native-chat.composer.agentMode', 'Mode')
  const label = choiceLabel(control.choices, control.current)
  const described = t('components.native-chat.composer.agentModeValue', 'Mode: {{mode}}', {
    mode: label
  })
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild disabled={control.disabled}>
            <Button
              ref={triggerRef}
              type="button"
              variant="ghost"
              size="xs"
              aria-label={described}
              className="min-w-0 shrink"
            >
              <Layers className="size-3.5 shrink-0" aria-hidden />
              <span data-composer-label className="truncate">
                {label}
              </span>
              <ChevronDown className="size-3" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {described}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        side="top"
        collisionPadding={8}
        className="w-64 max-w-(--radix-dropdown-menu-content-available-width)"
        onInteractOutside={onInteractOutside}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DropdownMenuRadioGroup aria-label={title} value={control.current}>
          {control.choices.map((choice) => (
            <DropdownMenuRadioItem
              key={choice.value}
              value={choice.value}
              disabled={control.disabled}
              onSelect={() => {
                notePick()
                control.select(choice.value)
                onSelected?.()
              }}
            >
              <div className="min-w-0 py-0.5">
                <span className="block truncate">{choice.label}</span>
                {choice.description ? (
                  <div className="text-xs font-normal text-muted-foreground">
                    {choice.description}
                  </div>
                ) : null}
              </div>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
