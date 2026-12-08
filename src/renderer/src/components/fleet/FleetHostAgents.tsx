import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { fleetAge } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import {
  fleetAgentActivityLabel,
  fleetAgentsSummary,
  type FleetAgentActivity
} from '../../../../shared/orchestration/fleet-dashboard/fleet-host-agents'
import type { HostAgentsState } from './use-host-agents'

const LIST_MAX = 25

const ACTIVITY_DOT: Record<FleetAgentActivity, string> = {
  working: 'bg-status-success',
  waiting: 'bg-status-warning',
  idle: 'bg-muted-foreground/50'
}

/** The host's agents in one line: "12 agents: 3 working, 9 idle", or why it is not known. */
export function useHostAgentsLine(state: HostAgentsState): string | null {
  const t = useTranslate()
  switch (state.kind) {
    case 'unreachable':
    case 'loading':
      return null
    case 'error':
      return t('fleet.agents.error', 'agents not readable: {{reason}}', { reason: state.message })
    case 'agents':
      return fleetAgentsSummary(t, state.agents)
  }
}

/** What runs on the host now, as its own runtime lists it: terminal agents, chats, bot and
 *  orchestration workers, busiest first. */
export function FleetHostAgentList({
  state,
  nowMs
}: {
  state: HostAgentsState
  nowMs: number
}): React.JSX.Element | null {
  const t = useTranslate()
  if (state.kind !== 'agents' || state.agents.agents.length === 0) {
    return null
  }
  const agents = state.agents.agents
  return (
    <div className="mt-2 space-y-1" data-fleet-host-agents>
      <p className="text-xs font-medium text-muted-foreground">
        {fleetAgentsSummary(t, state.agents)}
      </p>
      <ul className="space-y-0.5">
        {agents.slice(0, LIST_MAX).map((agent) => (
          <li key={agent.key} className="flex items-center gap-2 text-xs">
            <span
              className={cn('size-1.5 shrink-0 rounded-full', ACTIVITY_DOT[agent.activity])}
              aria-hidden
            />
            <span className="min-w-0 flex-1 truncate">
              {agent.title}
              <span className="text-muted-foreground">
                {' · '}
                {[
                  agent.agent ?? t('fleet.notAvailable', 'not available'),
                  agent.workspace || null,
                  agent.bot ? t('fleet.agents.bot', 'bot {{name}}', { name: agent.bot }) : null
                ]
                  .filter((part): part is string => part !== null)
                  .join(' · ')}
              </span>
            </span>
            <span className="shrink-0 text-muted-foreground">
              {fleetAgentActivityLabel(t, agent.activity)}
              {agent.since > 0
                ? ` · ${fleetAge(t, new Date(agent.since).toISOString(), nowMs)}`
                : ''}
            </span>
          </li>
        ))}
      </ul>
      {agents.length > LIST_MAX ? (
        <p className="text-xs text-muted-foreground">
          {t('fleet.agents.more', 'and {{n}} more', { n: agents.length - LIST_MAX })}
        </p>
      ) : null}
    </div>
  )
}
