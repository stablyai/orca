import { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import type { Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { AgentHookTarget } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { formatAgentProductName } from '../../../../shared/agent-status/presentation/agent-type-label'
import { agentNames } from './AgentHookConsentResult'

function AllAgentsIconRow({ agents }: { agents: readonly AgentHookTarget[] }): React.JSX.Element {
  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex flex-wrap items-center gap-1.5 pl-6 pt-1">
        {agents.map((agent) => {
          const label = formatAgentProductName(agent)
          return (
            <Tooltip key={agent}>
              <TooltipTrigger asChild>
                <span
                  role="img"
                  tabIndex={0}
                  aria-label={label}
                  title={label}
                  className="inline-flex size-4 shrink-0 items-center justify-center rounded-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <AgentTypeIcon agentType={agent} size={14} />
                </span>
              </TooltipTrigger>
              <TooltipContent side="top">{label}</TooltipContent>
            </Tooltip>
          )
        })}
      </div>
    </TooltipProvider>
  )
}

export function AgentHookAllAgentsToggle({
  agents,
  checked,
  disabled,
  onCheckedChange,
  t
}: {
  agents: readonly AgentHookTarget[]
  checked: boolean
  disabled: boolean
  onCheckedChange: (checked: boolean) => void
  t: Translate
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const descriptionId = useId()

  return (
    <div className="px-2 pt-2">
      <Collapsible open={expanded} onOpenChange={setExpanded}>
        <div className="flex items-center gap-2">
          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
            <Checkbox
              checked={checked}
              disabled={disabled}
              aria-describedby={descriptionId}
              onCheckedChange={(value) => onCheckedChange(value === true)}
            />
            <span className="text-[13px] leading-[18px]">
              {t('agentHookConsent.allAgents', 'Install for all my agents')}
            </span>
          </label>
          <CollapsibleTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted-disclosure"
              size="xs"
              aria-label={t('agentHookConsent.showAgents', 'Show {{count}} agents', {
                count: agents.length
              })}
            >
              <span>
                {t('agentHookConsent.agentCount', '{{count}} agents', {
                  count: agents.length
                })}
              </span>
              <ChevronDown
                className={cn(
                  'size-3.5 transition-transform duration-150 motion-reduce:transition-none',
                  expanded && 'rotate-180'
                )}
                aria-hidden
              />
            </Button>
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent>
          <AllAgentsIconRow agents={agents} />
        </CollapsibleContent>
        <span id={descriptionId} className="sr-only">
          {agentNames(agents)}
        </span>
      </Collapsible>
    </div>
  )
}
