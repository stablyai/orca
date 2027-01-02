import { ChevronDown, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { NativeChatEffortLabel } from './NativeChatEffortLabel'

export function appliesAfterTurnText(t: Translate): string {
  return t('components.native-chat.composer.appliesAfterTurn', 'Applies when this turn finishes')
}

export function NativeChatAppliesAfterTurnNote(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div role="status" className="border-t border-border px-3 py-1.5 text-xs text-muted-foreground">
      {appliesAfterTurnText(t)}
    </div>
  )
}

export function NativeChatSessionOptionPickerTrigger({
  triggerRef,
  ...props
}: {
  agentIcon?: string | null
  /** The logo that stands in for the whole label in a compact toolbar. */
  compactAgentIcon?: string | null
  executionHostId?: string
  modelLabel: string
  answeringModel?: string
  /** The options' values, shown after the model; empty when there are none to show. */
  optionsLabel: string
  effort?: React.ComponentProps<typeof NativeChatEffortLabel>
  accessibleName: string
  ariaDescription?: string | null
  tooltipLabel: string
  pendingSwitchHint?: string | null
  disabled: boolean
  disabledReason: string | null
  dispatched: boolean
  appliesAfterTurn: boolean
  triggerRef: React.Ref<HTMLButtonElement>
  onKeyDown: React.KeyboardEventHandler<HTMLButtonElement>
}): React.JSX.Element {
  const t = useTranslate()
  const { optionsLabel, effort, answeringModel } = props
  const answeringLabel = answeringModel
    ? t('components.native-chat.composer.answeringModel', 'Answering model: {{model}}', {
        model: answeringModel
      })
    : undefined
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <PopoverTrigger asChild>
          <Button
            ref={triggerRef}
            type="button"
            variant="chat-ghost"
            size="xs"
            aria-label={
              answeringLabel ? `${props.accessibleName}, ${answeringLabel}` : props.accessibleName
            }
            aria-description={props.ariaDescription || undefined}
            aria-disabled={props.disabled || undefined}
            className={
              answeringModel ? 'max-w-[min(24rem,100%)]' : props.agentIcon ? 'max-w-72' : 'max-w-64'
            }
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
            <span data-composer-label className="-mx-0.5 flex min-w-0 items-center gap-1">
              {props.agentIcon ? (
                <span
                  data-agent-icon={props.agentIcon}
                  aria-hidden
                  className="inline-flex shrink-0"
                >
                  <AgentVariantIcon
                    agent={props.agentIcon}
                    executionHostId={props.executionHostId}
                    size={12}
                  />
                </span>
              ) : null}
              <span className="truncate text-chat-foreground">{props.modelLabel}</span>
              {optionsLabel ? (
                <span className="shrink-0">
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
              {answeringModel ? (
                <>
                  <span className="shrink-0">→</span>
                  <span className="truncate text-chat-foreground">{answeringModel}</span>
                </>
              ) : null}
              <ChevronDown className="size-3 shrink-0" />
            </span>
            <span
              data-composer-compact-icon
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
                  <AgentVariantIcon
                    agent={props.compactAgentIcon}
                    executionHostId={props.executionHostId}
                    size={14}
                    className="size-3.5"
                  />
                ) : (
                  <AgentTypeIcon
                    agentType={props.compactAgentIcon}
                    executionHostId={props.executionHostId}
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
          {answeringLabel ? <div className="max-w-64 break-words">{answeringLabel}</div> : null}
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
          {props.appliesAfterTurn ? <div>{appliesAfterTurnText(t)}</div> : null}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}
