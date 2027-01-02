import { normalizeAgentHookWriteTarget } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  type AgentStatusHooksSettings,
  isAgentStatusHooksEnabledForAgent
} from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { isUserQuitExitStatus } from '#shared/terminal/shell/user-quit-exit-status'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

/** How the agent left its run's terminal at a shell prompt: `quit` by a user or with no word. */
export type RunAgentShellReturn = 'failed' | 'quit'

/** Null while the agent may still run or start here, and wherever the host cannot tell. */
export async function readRunAgentShellReturn(
  runtime: OrcaRuntimeService,
  run: AutomationRun,
  handle: string,
  agent: TuiAgent | null,
  settings: AgentStatusHooksSettings
): Promise<RunAgentShellReturn | null> {
  const { agents, launches, records } = runtime.parts
  const ptyId = run.terminalPtyId
  const pty = ptyId ? records.ptysById.get(ptyId) : undefined
  if (
    !agent ||
    !ptyId ||
    !run.terminalPaneKey ||
    // A replaced terminal (account switch, wake, restore) runs an agent this run did not launch.
    records.getTerminalPtyIdForHandle(handle) !== ptyId ||
    // Over SSH and in WSL a suspended agent reads as ended.
    !pty ||
    pty.connectionId ||
    pty.isWsl ||
    (await agents.readLaunchedAgentForeground(ptyId, agent)) !== 'shell'
  ) {
    return null
  }
  const launch = launches.getLaunchStatementForPty(ptyId, agent)
  const identity = agents.readPaneAgentIdentity(run.terminalPaneKey)
  // In a reused terminal an earlier run's agent ended before this run was sent.
  const sentAt = run.dispatchedAt ?? run.startedAt ?? run.createdAt
  if (identity) {
    // A held launch is starting an agent again.
    if (!identity.ended || launch) {
      return null
    }
    if (!identity.resumeKept) {
      return 'quit'
    }
    return (await agents.checkTerminalAgentPresence(handle, sentAt)) === 'exited' ? 'failed' : null
  }
  // An agent that never reports status looks the same whether it worked or failed to start.
  if (
    launch !== null ||
    !normalizeAgentHookWriteTarget(agent) ||
    !isAgentStatusHooksEnabledForAgent(settings, agent)
  ) {
    return null
  }
  const evidence = pty.launchEvidence?.kind === 'gone' ? pty.launchEvidence : undefined
  const exitCode = (evidence?.exitedAt ?? 0) >= sentAt ? evidence?.exitCode : undefined
  if (exitCode === undefined || isUserQuitExitStatus(exitCode)) {
    return 'quit'
  }
  // With no process on record, an agent stopped by Ctrl-Z or under a nested shell looks like a crash.
  return (await agents.confirmTerminalShellAlone(ptyId)) ? 'failed' : null
}
