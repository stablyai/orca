import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { fleetAge } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import {
  fleetAgentActivityLabel,
  fleetAgentRows,
  fleetAgentsSummary,
  type FleetAgentActivity
} from '../../../../shared/orchestration/fleet-dashboard/fleet-host-agents'
import {
  isFleetHostExpanded,
  setFleetHostExpanded
} from '../../../../shared/orchestration/fleet-dashboard/fleet-expanded-hosts'
import type { HostAgentsState } from './use-host-agents'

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
 *  orchestration workers, working first. With an expansionKey it starts as one summary line that
 *  opens to the list and stays open while the app runs; idle agents past a few wait for Show all. */
export function FleetHostAgentList({
  state,
  nowMs,
  expansionKey
}: {
  state: HostAgentsState
  nowMs: number
  expansionKey?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(() =>
    expansionKey === undefined ? true : isFleetHostExpanded(expansionKey)
  )
  const [showAllIdle, setShowAllIdle] = useState(false)
  if (state.kind !== 'agents' || state.agents.agents.length === 0) {
    return null
  }
  const summary = fleetAgentsSummary(t, state.agents)
  const rows = fleetAgentRows(state.agents, showAllIdle)
  const toggle = () => {
    if (expansionKey !== undefined) {
      setFleetHostExpanded(expansionKey, !open)
    }
    setOpen(!open)
  }
  return (
    <div className="mt-2 space-y-1" data-fleet-host-agents>
      {expansionKey === undefined ? (
        <p className="text-xs font-medium text-muted-foreground">{summary}</p>
      ) : (
        <button
          type="button"
          className="flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
          aria-expanded={open}
          onClick={toggle}
        >
          <ChevronRight
            className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')}
          />
          {summary}
        </button>
      )}
      {open ? (
        <ul className="space-y-0.5">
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
      ) : null}
      {open && rows.hiddenIdle > 0 ? (
        <button
          type="button"
          className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          onClick={() => setShowAllIdle(true)}
        >
          {t('fleet.agents.showAllIdle', 'Show all {{n}} idle', { n: state.agents.idle })}
        </button>
      ) : null}
    </div>
  )
}
