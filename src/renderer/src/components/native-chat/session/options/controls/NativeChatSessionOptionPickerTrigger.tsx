import { ChevronDown, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'

export function NativeChatSessionOptionPickerTrigger({
  triggerRef,
  ...props
}: {
  agentIcon?: string | null
  agentLabel?: string | null
  modelLabel: string
  /** The options' values, shown after the model; empty when there are none to show. */
  optionsLabel: string
  accessibleName: string
  tooltipLabel: string
  pendingSwitchHint?: string | null
  disabled: boolean
  disabledReason: string | null
  dispatched: boolean
  triggerRef: React.Ref<HTMLButtonElement>
  onKeyDown: React.KeyboardEventHandler<HTMLButtonElement>
}): React.JSX.Element {
  const t = useTranslate()
  const showAgentSuffix = Boolean(props.agentLabel && props.agentLabel !== props.modelLabel)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <PopoverTrigger asChild>
          <Button
            ref={triggerRef}
            type="button"
            variant="ghost"
            size="xs"
            aria-label={props.accessibleName}
            aria-disabled={props.disabled || undefined}
            className={props.agentIcon ? 'max-w-72' : 'max-w-64'}
            onClick={(event) => {
              if (props.disabled) {
                event.preventDefault()
              }
            }}
            onKeyDown={(event) => {
              if (props.disabled) {
                if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
                  event.preventDefault()
                }
                return
              }
              props.onKeyDown(event)
            }}
          >
            <span data-composer-label className="flex min-w-0 items-center gap-1">
              {/* The icon names the agent; its name stays in the tooltip. */}
              {props.agentIcon && isTuiAgent(props.agentIcon) ? (
                <span className="inline-flex shrink-0">
                  <AgentVariantIcon agent={props.agentIcon} size={12} className="size-3" />
                </span>
              ) : null}
              <span className="truncate text-chat-foreground">{props.modelLabel}</span>
              {!(props.agentIcon && isTuiAgent(props.agentIcon)) && showAgentSuffix ? (
                <span className="shrink-0">· {props.agentLabel}</span>
              ) : null}
              {props.optionsLabel ? <span className="shrink-0">{props.optionsLabel}</span> : null}
              <ChevronDown className="size-3 shrink-0" />
            </span>
            <SlidersHorizontal data-composer-compact-icon className="hidden size-3.5" />
          </Button>
        </PopoverTrigger>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        <div className="space-y-0.5">
          <div className="line-clamp-2 max-w-64 break-words">{props.tooltipLabel}</div>
          {props.pendingSwitchHint ? <div>{props.pendingSwitchHint}</div> : null}
          {props.disabledReason ? <div>{props.disabledReason}</div> : null}
          {props.dispatched ? (
            <div>
              {t(
                'components.native-chat.composer.sentNotConfirmed',
                'Sent to the agent — not confirmed'
              )}
            </div>
          ) : null}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}
