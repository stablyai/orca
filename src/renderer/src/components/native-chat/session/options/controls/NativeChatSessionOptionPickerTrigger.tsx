import { ChevronDown, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { ModelProviderIcon } from '@/components/agent/icons/ModelProviderIcon'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { LocalModelProviderIconId } from '../../../../../../../shared/native-chat/input/session-options/model-provider-icons'

export function NativeChatSessionOptionPickerTrigger({
  triggerRef,
  ...props
}: {
  agentIcon?: string | null
  modelProviderId?: LocalModelProviderIconId | 'qoder'
  modelLabel: string
  /** The options' values, shown after the model; empty when there are none to show. */
  optionsLabel: string
  accessibleName: string
  ariaDescription?: string | null
  tooltipLabel: string
  pendingSwitchHint?: string | null
  disabled: boolean
  disabledReason: string | null
  dispatched: boolean
  triggerRef: React.Ref<HTMLButtonElement>
  onKeyDown: React.KeyboardEventHandler<HTMLButtonElement>
  /** A first hover or focus, ahead of an open. */
  onWarm?: () => void
}): React.JSX.Element {
  const t = useTranslate()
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
            aria-description={props.ariaDescription || undefined}
            aria-disabled={props.disabled || undefined}
            className={props.agentIcon ? 'max-w-72' : 'max-w-64'}
            onPointerEnter={props.onWarm}
            onFocus={props.onWarm}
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
              {props.agentIcon && isTuiAgent(props.agentIcon) ? (
                <span
                  data-agent-icon={props.agentIcon}
                  aria-hidden
                  className="inline-flex shrink-0"
                >
                  <AgentVariantIcon agent={props.agentIcon} size={12} />
                </span>
              ) : null}
              <ModelProviderIcon providerId={props.modelProviderId} />
              <span className="truncate text-chat-foreground">{props.modelLabel}</span>
              {props.optionsLabel ? <span className="shrink-0">{props.optionsLabel}</span> : null}
              <ChevronDown className="size-3 shrink-0" />
            </span>
            <span data-composer-compact-icon className="hidden">
              <ModelProviderIcon
                providerId={props.modelProviderId}
                fallback={<SlidersHorizontal className="size-3.5" />}
              />
            </span>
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
