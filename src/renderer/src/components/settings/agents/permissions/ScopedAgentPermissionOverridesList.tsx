import { ChevronDown, Trash2 } from 'lucide-react'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  agentPermissionChoices,
  PERMISSION_CHOICE_AGENTS,
  type AgentPermissionChoice
} from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { Button } from '../../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuTrigger
} from '../../../ui/dropdown-menu'
import {
  AgentPermissionChoiceItems,
  AgentPermissionChoiceName,
  useShownPermissionChoice
} from '../../../agent/launch-settings/AgentPermissionChoiceItems'

export function ScopedAgentPermissionOverridesList({
  overrides,
  ownLabel,
  chatOwnSupported,
  disabled = false,
  indent = false,
  removeLabel,
  onChange,
  onRemove
}: {
  overrides: Partial<Record<TuiAgent, AgentPermissionChoice>> | undefined
  ownLabel: string
  chatOwnSupported: boolean
  disabled?: boolean
  indent?: boolean
  removeLabel: (agentLabel: string) => string
  onChange: (agent: TuiAgent, choice: AgentPermissionChoice) => void
  onRemove: (agent: TuiAgent) => void
}): React.JSX.Element | null {
  const shownChoice = useShownPermissionChoice()
  const agents = PERMISSION_CHOICE_AGENTS.filter((agent) => overrides?.[agent] !== undefined)
  if (agents.length === 0) {
    return null
  }
  return (
    <div className={indent ? 'space-y-1 border-t border-border/40 pt-2' : 'space-y-1.5'}>
      {agents.map((agent) => {
        const agentChoice = overrides?.[agent]
        if (!agentChoice) {
          return null
        }
        const label = getAgentLabel(agent)
        return (
          <div
            key={agent}
            className={
              indent
                ? 'flex flex-wrap items-center justify-between gap-2 pl-5'
                : 'flex flex-wrap items-center justify-between gap-2 py-1'
            }
          >
            <span className={indent ? 'text-xs text-muted-foreground' : 'text-xs font-medium'}>
              {label}
            </span>
            <div className="flex items-center gap-1.5">
              <DropdownMenu>
                <DropdownMenuTrigger asChild disabled={disabled}>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    className="w-44 max-w-full justify-between"
                  >
                    <AgentPermissionChoiceName choice={agentChoice} ownLabel={ownLabel} truncate />
                    <ChevronDown className="size-3 shrink-0" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" collisionPadding={8} className="w-72">
                  <DropdownMenuRadioGroup value={shownChoice(agentChoice) ?? ''}>
                    <AgentPermissionChoiceItems
                      choices={agentPermissionChoices(agent)}
                      agent={agent}
                      ownLabel={ownLabel}
                      chatOwnSupported={chatOwnSupported}
                      disabled={disabled}
                      onSelect={(next) => onChange(agent, next)}
                    />
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={disabled}
                aria-label={removeLabel(label)}
                onClick={() => onRemove(agent)}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </div>
          </div>
        )
      })}
    </div>
  )
}
