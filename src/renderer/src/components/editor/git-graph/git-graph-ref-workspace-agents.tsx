import { useCallback } from 'react'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import { CompactAgentRow } from '@/components/sidebar/workspace-card/activity/worktree-card-compact-agent-row'
import { useWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/useWorktreeAgentRows'
import { activateWorktreeAgentPane } from '@/lib/agent-session/open/use-worktree-agent-activation'
import { agentRowDisplayDotState } from '#shared/agent-row-dot-state'
import { SUMMARY_STATE_ORDER } from '@/lib/agent-status/presentation/agent-summary-state-order'
import { resolveRowProgramStatus } from '@/lib/program-status/agent-row-presentation'
import { useNow } from '@/lib/window-activity/use-now'
import { useTranslate } from '@/i18n/use-translate'
import type { Worktree } from '#shared/worktree/types'

/** The agent sessions of the workspace that has this ref checked out, so the graph tells who worked on a branch. */
export function GitGraphRefWorkspaceAgents({ worktree }: { worktree: Worktree }) {
  const t = useTranslate()
  const rows = useWorktreeAgentRows(worktree.id, true, worktree.hostId)
  const now = useNow(30_000, rows.length > 0)
  const onActivate = useCallback(
    (tabId: string, paneKey: string) =>
      activateWorktreeAgentPane(worktree.id, tabId, paneKey, worktree.hostId),
    [worktree.id, worktree.hostId]
  )
  if (rows.length === 0) {
    return null
  }
  // The chip shows the session needing attention first, as the sidebar card does.
  const states = new Set(
    rows.map((row) => resolveRowProgramStatus(row).dotStateOverride ?? agentRowDisplayDotState(row))
  )
  const state = SUMMARY_STATE_ORDER.find((candidate) => states.has(candidate)) ?? 'idle'
  const label = t('gitGraph.workspaceAgents', 'Agents in this workspace')
  return (
    <HoverCard openDelay={200} closeDelay={120}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          className="inline-flex shrink-0 items-center gap-0.5 rounded-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          aria-label={t(
            'gitGraph.workspaceAgentsSummary',
            'Agents in this workspace: {{sessions}}, {{state}}',
            { sessions: rows.length, state: agentStateLabel(state, t) }
          )}
          // Hovering the marker must not select or expand the row under it.
          onClick={(event) => event.stopPropagation()}
        >
          <AgentStateDot state={state} title={null} />
          {rows.length > 1 && (
            <span className="text-2xs leading-none tabular-nums">{rows.length}</span>
          )}
        </button>
      </HoverCardTrigger>
      <HoverCardContent
        align="start"
        variant="workspace-details"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="pb-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          {label}
        </div>
        {rows.map((agent) => (
          <CompactAgentRow
            key={agent.paneKey}
            agent={agent}
            now={now}
            showModel={false}
            cacheTimerActive={false}
            onActivate={onActivate}
          />
        ))}
      </HoverCardContent>
    </HoverCard>
  )
}
