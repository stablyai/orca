import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { withStartupUpdatePromptSuppressionEnv } from '../../../../shared/agent-launch/startup/agent-startup-update-prompt'
import {
  agentLaunchQuotingShell,
  type AgentLaunchRuntime
} from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import { withPowerShellCallOperator } from '../../../../shared/agent-launch/startup/powershell-call-operator'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { launchStatement } from '../../terminal/launch/launch-evidence'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { PaneRestartSession } from './restart-agent-pane-types'

/** Replays a host-owned Antigravity pane's recorded launch recipe when restarted before any conversation id exists. */
export function resolveRecordedFreshAntigravityRestartCommand(
  pty: RuntimePtyWorktreeRecord,
  session: PaneRestartSession,
  disabledTuiAgents: GlobalSettings['disabledTuiAgents'] | undefined,
  resolveLaunchRuntime: () => AgentLaunchRuntime
) {
  const statement = launchStatement(pty, 'antigravity')
  const launchConfig =
    statement !== undefined ? (statement ?? undefined) : (pty.launchConfig ?? undefined)
  const recordedCommand =
    session.agent === 'antigravity' && pty.launchAgent === 'antigravity'
      ? launchConfig?.agentCommand?.trim()
      : undefined
  if (!recordedCommand || !launchConfig || !isTuiAgentEnabled(session.agent, disabledTuiAgents)) {
    return null
  }
  const launchRuntime = resolveLaunchRuntime()
  return {
    command: withPowerShellCallOperator(recordedCommand, agentLaunchQuotingShell(launchRuntime)),
    env: withStartupUpdatePromptSuppressionEnv(session.agent, launchConfig.agentEnv),
    launchConfig,
    launchAgent: session.agent,
    startupCommandDelivery: 'shell-ready' as const,
    launchRuntime
  }
}
