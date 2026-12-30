import { ArrowRight, ChevronDown, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { NativeChatEffortLabel } from './NativeChatEffortLabel'

export function NativeChatSessionOptionPickerTrigger({
  triggerRef,
  ...props
}: {
  agentIcon?: string | null
  /** The logo that stands in for the whole label in a compact toolbar. */
  compactAgentIcon?: string | null
  modelLabel: string
  /** The options' values, shown after the model; empty when there are none to show. */
  optionsLabel: string
  effort?: React.ComponentProps<typeof NativeChatEffortLabel>
  /** The model answering in place of `modelLabel`; the options shown stay the selection's. */
  answeringModel?: string
  answeringLabel?: string | null
  accessibleName: string
  ariaDescription?: string | null
  tooltipLabel: string
  pendingSwitchHint?: string | null
  disabled: boolean
  disabledReason: string | null
  dispatched: boolean
  triggerRef: React.Ref<HTMLButtonElement>
  onKeyDown: React.KeyboardEventHandler<HTMLButtonElement>
}): React.JSX.Element {
  const t = useTranslate()
  const { optionsLabel, effort, answeringModel } = props
  const chevron = <ChevronDown className="size-3 shrink-0" />
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <PopoverTrigger asChild>
          <Button
            ref={triggerRef}
            type="button"
            variant="chat-ghost"
            size="xs"
            aria-label={props.accessibleName}
            aria-description={props.ariaDescription || undefined}
            aria-disabled={props.disabled || undefined}
            className={answeringModel ? 'max-w-96' : props.agentIcon ? 'max-w-72' : 'max-w-64'}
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
            {/* Why: -mx-0.5 keeps the px-1.5 inset a direct svg child used to give xs buttons. */}
            {/* A compact toolbar shows only the logo, but keeps both names while another model answers. */}
            <span
              data-composer-label={answeringModel ? undefined : true}
              className="-mx-0.5 flex min-w-0 items-center gap-1"
            >
              {props.agentIcon && isTuiAgent(props.agentIcon) ? (
                <span
                  data-agent-icon={props.agentIcon}
                  aria-hidden
                  className="inline-flex shrink-0"
                >
                  <AgentVariantIcon agent={props.agentIcon} size={12} />
                </span>
              ) : null}
              <span
                className={cn(
                  'truncate text-chat-foreground',
                  answeringModel && 'group-data-[compact=true]/toolbar:max-w-16'
                )}
              >
                {props.modelLabel}
              </span>
              {optionsLabel ? (
                <span data-composer-label={answeringModel ? true : undefined} className="shrink-0">
                  {effort ? (
                    <>
                      <NativeChatEffortLabel {...effort} />
                      {optionsLabel.slice(effort.label.length)}
                    </>
                  ) : (
                    optionsLabel
                  )}
                </span>
              ) : null}
              {answeringModel ? null : chevron}
            </span>
            {answeringModel ? (
              <>
                <span className="flex min-w-0 max-w-40 items-center gap-1 group-data-[compact=true]/toolbar:max-w-24">
                  <ArrowRight className="size-3 shrink-0" />
                  <span className="truncate text-chat-foreground">{answeringModel}</span>
                </span>
                <span data-composer-label className="-mr-0.5 shrink-0">
                  {chevron}
                </span>
              </>
            ) : null}
            <span
              data-composer-compact-icon={answeringModel ? undefined : true}
              aria-hidden
              className="-mx-0.5 hidden size-3.5 shrink-0"
            >
              <span
                key={effort?.step?.value}
                data-effort-nudge={effort?.step?.direction}
                className="grid size-full place-items-center"
              >
                {!props.compactAgentIcon ? (
                  <SlidersHorizontal className="size-3.5" />
                ) : isTuiAgent(props.compactAgentIcon) ? (
                  <AgentVariantIcon agent={props.compactAgentIcon} size={14} className="size-3.5" />
                ) : (
                  <AgentTypeIcon
                    agentType={props.compactAgentIcon}
                    size={14}
                    className="size-3.5"
                  />
                )}
              </span>
            </span>
          </Button>
        </PopoverTrigger>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        <div className="space-y-0.5">
          <div className="line-clamp-2 max-w-64 break-words">{props.tooltipLabel}</div>
          {props.answeringLabel ? (
            <div className="max-w-64 break-words">{props.answeringLabel}</div>
          ) : null}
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
