import type { ComponentProps, ReactElement, ReactNode, Ref } from 'react'
import { ChevronDown, MessageSquare, SquareTerminal, Terminal } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentDefaultContextMenu } from './agent-combobox-items'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { AgentPickerSurface } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { NativeChatModelPillLabel } from '../native-chat/session/options/controls/NativeChatModelPillLabel'
import { isTypedCharacterKey } from './use-agent-launch-picker-typed-query'

/** Where an agent opens, as the field and its accessible name say it. */
export function agentSurfaceName(surface: AgentPickerSurface, t: Translate): string {
  return surface === 'chat'
    ? t('agentPicker.surfaceChat', 'Chat')
    : t('agentPicker.surfaceTerminal', 'Terminal')
}

/** The agent field's closed face: an icon, the label and its muted detail. `muted` reads the label as
 *  a placeholder, for a choice that names no agent. */
export function AgentLaunchPickerTriggerLabel({
  icon,
  label,
  detail,
  muted,
  surface
}: {
  icon: ReactNode
  label: string
  detail?: string
  muted?: boolean
  /** Shown right-aligned and muted: where the agent opens. */
  surface?: AgentPickerSurface
}) {
  return (
    <>
      {icon}
      <span className={cn('min-w-0 flex-1 truncate text-left', muted && 'text-muted-foreground')}>
        {label}
        {detail ? <span className="text-muted-foreground"> · {detail}</span> : null}
      </span>
      {surface ? (
        <span className="flex shrink-0 items-center text-muted-foreground" aria-hidden="true">
          {surface === 'chat' ? (
            <MessageSquare className="size-3.5" />
          ) : (
            <SquareTerminal className="size-3.5" />
          )}
        </span>
      ) : null}
    </>
  )
}

function OpensInTerminal({ children }: { children: ReactElement }) {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {t('agentPicker.opensInTerminal', 'Opens in terminal')}
      </TooltipContent>
    </Tooltip>
  )
}

export function AgentLaunchPickerTrigger({
  triggerRef,
  inline,
  triggerName,
  disabled,
  open,
  settled,
  icon,
  label,
  detail,
  muted,
  surface,
  terminalBadge = false,
  effortOf,
  isDefault = false,
  onSetDefault,
  onTriggerEnter,
  onTypeahead
}: {
  triggerRef: Ref<HTMLButtonElement>
  inline?: boolean | 'chip'
  triggerName: string
  disabled?: boolean
  open: boolean
  settled: boolean
  icon: ReactNode
  label: string
  detail?: string
  muted?: boolean
  surface?: AgentPickerSurface
  /** The chip opens a terminal, not a chat. */
  terminalBadge?: boolean
  isDefault?: boolean
  onSetDefault?: () => void
  onTriggerEnter?: () => void
  onTypeahead: (key: string) => void
} & Pick<ComponentProps<typeof NativeChatModelPillLabel>, 'effortOf'>) {
  const t = useTranslate()
  return (
    <AgentDefaultContextMenu isDefault={isDefault} onSetDefault={onSetDefault}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          data-agent-launch-picker-trigger="true"
          // Why: the name carries the shown choice, as screen readers and voice control read it.
          aria-label={inline === true ? undefined : triggerName}
          variant={inline === 'chip' ? 'ghost' : 'outline'}
          size={inline ? 'xs' : 'default'}
          className={
            inline === 'chip'
              ? terminalBadge
                ? 'max-w-80'
                : 'max-w-72'
              : inline
                ? 'min-w-0 max-w-full'
                : 'w-full min-w-0'
          }
          disabled={disabled || !settled}
          onKeyDown={(event) => {
            if (open) {
              return
            }
            if (event.key === 'Enter' && onTriggerEnter) {
              event.preventDefault()
              event.stopPropagation()
              onTriggerEnter()
              return
            }
            if (settled && isTypedCharacterKey(event) && /\S/.test(event.key)) {
              event.preventDefault()
              onTypeahead(event.key)
            }
          }}
        >
          {inline === 'chip' ? (
            <NativeChatModelPillLabel
              icon={icon}
              modelLabel={label}
              optionsLabel={detail}
              effortOf={effortOf}
              badge={
                terminalBadge ? (
                  <Badge variant="chip" className="ml-0.5">
                    <Terminal />
                    {agentSurfaceName('terminal', t)}
                  </Badge>
                ) : undefined
              }
              compactIcon={
                terminalBadge ? (
                  <>
                    {icon}
                    <OpensInTerminal>
                      <Badge variant="chip">
                        <Terminal />
                      </Badge>
                    </OpensInTerminal>
                  </>
                ) : (
                  icon
                )
              }
            />
          ) : (
            <>
              <AgentLaunchPickerTriggerLabel
                icon={icon}
                label={label}
                detail={detail}
                muted={muted}
                surface={surface}
              />
              <ChevronDown
                className={inline ? 'size-3 opacity-60' : 'size-3.5 text-muted-foreground'}
              />
            </>
          )}
        </Button>
      </DropdownMenuTrigger>
    </AgentDefaultContextMenu>
  )
}
