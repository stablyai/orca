import { Server } from 'lucide-react'
import type { BotCreateOfferAgent } from '../../../../shared/bots/bot-create-offer-view'
import { AgentIcon } from '../agent/icons/AgentIcon'
import { StateIndicatorTooltip } from '../agent/status/StateIndicatorTooltip'

export function NativeChatBotOfferHost({
  host,
  agent
}: {
  host: string | null | undefined
  agent: BotCreateOfferAgent | null
}): React.JSX.Element | null {
  if (!host && !agent) {
    return null
  }
  return (
    <div className="mt-0.5 mb-1.5 overflow-hidden text-xs text-muted-foreground">
      {/* Clip the separator of whichever group starts a line. */}
      <div className="-ml-3.5 flex flex-wrap items-baseline *:flex *:min-w-0 *:max-w-full">
        {host ? (
          <span>
            <span className="w-3.5 shrink-0 text-center" aria-hidden>
              ·
            </span>
            <span className="inline-flex min-w-0 items-center gap-1 [overflow-wrap:anywhere]">
              <Server className="size-3 shrink-0" aria-hidden />
              {host}
            </span>
          </span>
        ) : null}
        {agent ? (
          <span>
            <span className="w-3.5 shrink-0 text-center" aria-hidden>
              ·
            </span>
            <StateIndicatorTooltip label={agent.label}>
              <span
                role="img"
                aria-label={agent.label}
                className="inline-flex min-w-0 items-center gap-1"
              >
                <span className="flex shrink-0" aria-hidden>
                  <AgentIcon agent={agent.agent} size={12} />
                </span>
                <span className="[overflow-wrap:anywhere]">{agent.text}</span>
              </span>
            </StateIndicatorTooltip>
          </span>
        ) : null}
      </div>
    </div>
  )
}
