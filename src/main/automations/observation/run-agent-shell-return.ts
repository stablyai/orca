import { normalizeAgentHookWriteTarget } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  type AgentStatusHooksSettings,
  isAgentStatusHooksEnabledForAgent
} from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { isUserQuitExitStatus } from '#shared/terminal/shell/user-quit-exit-status'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readLaunchCommandOutput } from '../../runtime/terminal/wait/launched-agent-exit-watch'

const isMissingCommandExit = (code: number): boolean =>
  code === 126 || code === 127 || (process.platform === 'win32' && (code === 1 || code === 9009))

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
  if (identity) {
    // A held launch is starting an agent again.
    if (!identity.ended || launch) {
      return null
    }
    return identity.resumeKept ? 'failed' : 'quit'
  }
  if (launch !== null || pty.launchHasMoreSteps) {
    return null
  }
  const hasHooks =
    normalizeAgentHookWriteTarget(agent) !== null &&
    isAgentStatusHooksEnabledForAgent(settings, agent)
  const evidence = pty.launchEvidence
  const exitCode = evidence?.kind === 'gone' ? evidence.exitCode : undefined
  if (exitCode === undefined || isUserQuitExitStatus(exitCode)) {
    return hasHooks ? 'quit' : null
  }
  // Without hooks, only POSIX non-start (126-127) and signal (129-159) codes prove death over normal exit.
  if (!hasHooks && exitCode !== 126 && exitCode !== 127 && (exitCode < 129 || exitCode > 159)) {
    return null
  }
  // With no process on record, an agent stopped by Ctrl-Z or under a nested shell looks like a crash.
  return (await agents.confirmTerminalShellAlone(ptyId)) ? 'failed' : null
}

/** Only this single-step launch's own finished command output, when the agent never started. */
export function readRunLaunchCommandOutput(
  runtime: OrcaRuntimeService,
  run: AutomationRun,
  handle: string
): string | null {
  const { agents, output, records } = runtime.parts
  const ptyId = run.terminalPtyId
  const pty = ptyId ? records.ptysById.get(ptyId) : undefined
  const evidence = pty?.launchEvidence
  if (
    !ptyId ||
    !run.terminalPaneKey ||
    records.getTerminalPtyIdForHandle(handle) !== ptyId ||
    !pty ||
    pty.connectionId ||
    pty.isWsl ||
    pty.launchHasMoreSteps ||
    agents.readPaneAgentIdentity(run.terminalPaneKey) ||
    evidence?.kind !== 'gone' ||
    evidence.incarnationId !== pty.incarnationId ||
    evidence.laterCommandFinished ||
    evidence.exitCode === undefined ||
    !isMissingCommandExit(evidence.exitCode)
  ) {
    return null
  }
  const recent = output.readRecentTerminalOutput(ptyId)
  return recent ? readLaunchCommandOutput(recent, { requireStart: true }) || null : null
}
