import { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import type { Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { AgentHookTarget } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { formatAgentProductName } from '../../../../shared/agent-status/presentation/agent-type-label'
import { agentNames } from './AgentHookConsentResult'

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
  const [open, setOpen] = useState(false)
  const descriptionId = useId()
  const allAgentsLabel = t('agentHookConsent.allAgents', 'Install for all my agents')
  const listLabel = t('agentHookConsent.showAgents', 'Show which agents')

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div className="flex items-center gap-1.5">
          <Checkbox
            checked={checked}
            disabled={disabled}
            aria-label={allAgentsLabel}
            aria-describedby={descriptionId}
            onCheckedChange={(value) => onCheckedChange(value === true)}
          />
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="inlineChip">
              <span className="text-[13px] leading-[18px] font-normal">{allAgentsLabel}</span>
              <ChevronDown
                className={cn(
                  'size-3.5 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none',
                  open && 'rotate-180'
                )}
                aria-hidden
              />
            </Button>
          </PopoverTrigger>
          <span id={descriptionId} className="sr-only">
            {agentNames(agents)}
          </span>
        </div>
      </PopoverAnchor>
      <PopoverContent
        tone="panel"
        side="bottom"
        align="start"
        sideOffset={4}
        collisionPadding={12}
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div role="list" aria-label={listLabel} className="w-(--radix-popover-trigger-width) p-1.5">
          {agents.map((agent) => (
            <div
              key={agent}
              role="listitem"
              className="flex items-center gap-2 rounded-sm px-2 py-1 text-xs text-popover-foreground"
            >
              <span className="inline-flex size-4 shrink-0 items-center justify-center" aria-hidden>
                <AgentTypeIcon agentType={agent} size={14} />
              </span>
              <span>{formatAgentProductName(agent)}</span>
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
