import { MCP_TOKEN_ENV } from '../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { withLoopbackNoProxy } from '../../../mcp-servers/session-mcp-tools'
import { overlayWithScrubbedProxyEnv } from '../../agent-session/environment/structured-agent-launch-env'
import type { AgentTeam, TeamPane } from './claude-agent-teams-types'

export type SplitTarget = { pane: TeamPane; direction: 'horizontal' | 'vertical' }

export function paneEnv(
  team: AgentTeam,
  fakePaneId: string,
  extraEnv?: Record<string, string>
): Record<string, string> {
  const merged = overlayWithScrubbedProxyEnv(team.baseEnv, extraEnv, extraEnv, process.platform)
  // Keep loopback bypass when the team relays MCP tools, even if a pane overrides HTTPS_PROXY.
  const effective = merged[MCP_TOKEN_ENV] ? withLoopbackNoProxy(merged) : merged
  return {
    ...effective,
    TMUX_PANE: fakePaneId,
    ORCA_AGENT_TEAMS_LEADER_PANE: team.leaderPane
  }
}

export function removeTeamPane(team: AgentTeam, fakePaneId: string): void {
  team.panes.delete(fakePaneId)
  team.paneOrder = team.paneOrder.filter((id) => id !== fakePaneId)
  team.paneOrder.forEach((id, index) => {
    const entry = team.panes.get(id)
    if (entry) {
      entry.index = index
    }
  })
  if (team.previouslyFocusedPane === fakePaneId) {
    team.previouslyFocusedPane = null
  }
  if (team.mainVertical?.lastColumnPane === fakePaneId) {
    team.mainVertical.lastColumnPane =
      [...team.paneOrder].toReversed().find((id) => id !== team.leaderPane) ?? null
  }
}

export function findFallbackTeammatePane(
  team: AgentTeam,
  excludePaneIds?: ReadonlySet<string>
): TeamPane | undefined {
  const candidateId = [...team.paneOrder]
    .toReversed()
    .find(
      (id) =>
        id !== team.leaderPane &&
        !excludePaneIds?.has(id) &&
        !team.panes.get(id)?.respawnBlockedReason
    )
  return candidateId ? team.panes.get(candidateId) : undefined
}

export function resolveSplitTarget(
  team: AgentTeam,
  targetPane: TeamPane,
  horizontal: boolean
): SplitTarget {
  if (horizontal && team.mainVertical?.lastColumnPane) {
    return {
      pane: team.panes.get(team.mainVertical.lastColumnPane) ?? targetPane,
      direction: 'horizontal'
    }
  }
  // tmux -h means left/right; Orca names the vertical divider.
  return { pane: targetPane, direction: horizontal ? 'vertical' : 'horizontal' }
}

export function resolveRespawnTarget(
  team: AgentTeam,
  pane: TeamPane
): { initialTarget: SplitTarget; leaderFallbackDirection: 'horizontal' | 'vertical' } {
  const leader = team.panes.get(team.leaderPane)!
  const origin =
    (pane.splitFromPane && pane.splitFromPane !== pane.fakePaneId
      ? team.panes.get(pane.splitFromPane)
      : undefined) ??
    findFallbackTeammatePane(team, new Set([pane.fakePaneId])) ??
    leader
  const leaderFallbackDirection: 'horizontal' | 'vertical' =
    pane.splitFromPane === team.leaderPane ? (pane.splitDirection ?? 'vertical') : 'vertical'
  const direction: 'horizontal' | 'vertical' =
    origin.fakePaneId === team.leaderPane
      ? leaderFallbackDirection
      : (pane.splitDirection ?? 'horizontal')
  return { initialTarget: { pane: origin, direction }, leaderFallbackDirection }
}

export function updateMainVerticalAfterSplit(
  team: AgentTeam,
  fakePaneId: string,
  splitTarget: SplitTarget
): void {
  if (team.mainVertical) {
    team.mainVertical.lastColumnPane = fakePaneId
  } else if (
    splitTarget.direction === 'vertical' &&
    splitTarget.pane.fakePaneId === team.leaderPane
  ) {
    team.mainVertical = { mainPane: team.leaderPane, lastColumnPane: fakePaneId }
  }
}

export function formatContext(team: AgentTeam, pane: TeamPane): Record<string, string> {
  return {
    session_name: team.sessionName,
    session_id: '$0',
    client_control_mode: '0',
    window_id: '@0',
    window_index: team.windowIndex,
    window_name: 'agent-teams',
    window_active: '1',
    window_flags: '*',
    pane_id: pane.fakePaneId,
    pane_index: String(pane.index),
    pane_active: pane.fakePaneId === team.leaderPane ? '1' : '0',
    pane_title: '',
    pane_width: '',
    pane_height: '',
    pane_left: '',
    pane_top: '',
    window_width: '',
    window_height: ''
  }
}
