import { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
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
  const triggerLabel = t('agentHookConsent.showAgents', 'Show which agents')

  return (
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
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost-muted-disclosure"
            size="icon-xs"
            aria-label={triggerLabel}
          >
            <ChevronDown
              className={cn(
                'size-3.5 transition-transform duration-150 motion-reduce:transition-none',
                open && 'rotate-180'
              )}
              aria-hidden
            />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          tone="panel"
          side="right"
          align="end"
          sideOffset={28}
          collisionPadding={12}
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <div role="list" aria-label={triggerLabel} className="min-w-44 p-1.5">
            {agents.map((agent) => (
              <div
                key={agent}
                role="listitem"
                className="flex items-center gap-2 rounded-sm px-2 py-1 text-xs text-popover-foreground"
              >
                <span
                  className="inline-flex size-4 shrink-0 items-center justify-center"
                  aria-hidden
                >
                  <AgentTypeIcon agentType={agent} size={14} />
                </span>
                <span>{formatAgentProductName(agent)}</span>
              </div>
            ))}
          </div>
        </PopoverContent>
      </Popover>
      <span id={descriptionId} className="sr-only">
        {agentNames(agents)}
      </span>
    </div>
  )
}
