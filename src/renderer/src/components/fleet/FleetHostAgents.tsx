import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { fleetAge } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import {
  fleetAgentActivityLabel,
  fleetAgentRows,
  fleetAgentStates,
  fleetAgentsSummary,
  type FleetAgentActivity
} from '../../../../shared/orchestration/fleet-dashboard/fleet-host-agents'
import type { HostAgentsState } from './use-host-agents'
import { FleetDisclosure } from './FleetDisclosure'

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
 *  orchestration workers, working first. One "Agents (n)" row, collapsed until opened; idle agents
 *  past a few wait for Show all. */
export function FleetHostAgentList({
  state,
  nowMs,
  expansionKey
}: {
  state: HostAgentsState
  nowMs: number
  expansionKey: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const [showAllIdle, setShowAllIdle] = useState(false)
  if (state.kind !== 'agents' || state.agents.agents.length === 0) {
    return null
  }
  const rows = fleetAgentRows(state.agents, showAllIdle)
  return (
    <FleetDisclosure
      expansionKey={`${expansionKey}:agents`}
      title={t('fleet.agents.title', 'Agents ({{n}})', { n: state.agents.agents.length })}
      detail={fleetAgentStates(t, state.agents)}
    >
      <ul className="space-y-0.5" data-fleet-host-agents>
        {rows.shown.map((agent) => (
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
      {rows.hiddenIdle > 0 ? (
        <button
          type="button"
          className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          onClick={() => setShowAllIdle(true)}
        >
          {t('fleet.agents.showAllIdle', 'Show all {{n}} idle', { n: state.agents.idle })}
        </button>
      ) : null}
    </FleetDisclosure>
  )
}
