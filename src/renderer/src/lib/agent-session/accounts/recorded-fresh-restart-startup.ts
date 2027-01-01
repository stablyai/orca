import type { AgentResumeLaunchTarget } from '@/lib/agent-session/resume/agent-resume-launch-target'
import type { AppState } from '@/store/types'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { withStartupUpdatePromptSuppressionEnv } from '#shared/agent-launch/startup/agent-startup-update-prompt'
import { withPowerShellCallOperator } from '#shared/agent-launch/startup/powershell-call-operator'
import type { AgentAccountRestartStartup } from './agent-account-restart-startup'

/** Replays a pane's recorded Antigravity or Codex copy command when restarted before any conversation id exists. */
export function recordedFreshAccountRestartStartup(
  agent: 'antigravity' | 'codex',
  state: AppState,
  args: { tabId: string; leafId: string; worktreeId: string },
  resolveTarget: () => AgentResumeLaunchTarget
): AgentAccountRestartStartup | null {
  const paneKey = makePaneKey(args.tabId, args.leafId)
  const entry = state.agentLaunchConfigByPaneKey[paneKey]
  const agentCommand = entry?.launchConfig.agentCommand?.trim()
  if (
    !entry ||
    entry.identity.agentType !== agent ||
    !agentCommand ||
    (agent === 'codex' && !entry.launchConfig.agentCopy)
  ) {
    return null
  }
  const status = state.agentStatusByPaneKey.get(paneKey)
  const tab = state.tabsByWorktree[args.worktreeId]?.find(
    (candidate) => candidate.id === args.tabId
  )
  const livePtyId =
    status?.terminalHandle ??
    state.terminalLayoutsByTabId[args.tabId]?.ptyIdsByLeafId?.[args.leafId]
  const invocationAttested = status
    ? status.agentType === agent && status.launchAttested !== false
    : tab?.launchAgent === agent
  const matchesIdentity =
    (!entry.identity.tabId || entry.identity.tabId === args.tabId) &&
    (!entry.identity.leafId || entry.identity.leafId === args.leafId) &&
    (!entry.identity.terminalHandle || entry.identity.terminalHandle === livePtyId)
  if (!invocationAttested || !matchesIdentity) {
    return null
  }
  const target = resolveTarget()
  const env = withStartupUpdatePromptSuppressionEnv(agent, entry.launchConfig.agentEnv)
  return {
    command: withPowerShellCallOperator(agentCommand, target.shell),
    startupCommandDelivery: 'shell-ready',
    launchAgent: agent,
    ...(env && Object.keys(env).length > 0 ? { env } : {}),
    launchConfig: entry.launchConfig
  }
}
