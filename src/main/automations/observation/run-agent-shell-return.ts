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

/** A shell's status for a command it could not run or saw killed; finished work can exit 1, and Ctrl-C exits 130. */
export const provesDeath = (exitCode: number): boolean =>
  exitCode >= 126 && exitCode <= 159 && exitCode !== 128 && exitCode !== 130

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
  if (launch !== null) {
    return null
  }
  const reportsStatus =
    normalizeAgentHookWriteTarget(agent) && isAgentStatusHooksEnabledForAgent(settings, agent)
  const evidence = pty.launchEvidence?.kind === 'gone' ? pty.launchEvidence : undefined
  const sentAt = run.dispatchedAt ?? run.startedAt ?? 0
  // In a reused terminal an earlier run's launch ended before this run was sent.
  const exitCode = (evidence?.exitedAt ?? 0) >= sentAt ? evidence?.exitCode : undefined
  if (exitCode === undefined || isUserQuitExitStatus(exitCode)) {
    return reportsStatus ? 'quit' : null
  }
  // No hook tells an agent restarted by hand during this run from the one that died.
  if (!reportsStatus && (!provesDeath(exitCode) || evidence?.laterCommandFinished)) {
    return null
  }
  // With no process on record, an agent stopped by Ctrl-Z or under a nested shell looks like a crash.
  return (await agents.confirmTerminalShellAlone(ptyId)) ? 'failed' : null
}

/** The line where the shell refused the run's launch command; null once another command has run since. */
export function readRefusedLaunchLine(
  runtime: OrcaRuntimeService,
  run: AutomationRun,
  command: string
): string | null {
  const { output, records } = runtime.parts
  const evidence = records.ptysById.get(run.terminalPtyId ?? '')?.launchEvidence
  if (evidence?.kind !== 'gone' || evidence.laterCommandFinished) {
    return null
  }
  const { exitCode } = evidence
  const refusal =
    exitCode === 126 || exitCode === 127
      ? /not found|no such file|unknown command|permission denied|cannot execute/i
      : // PowerShell exits 1 for a command it cannot find, as an agent that ran can.
        /is not recognized as (?:the|a) name of a cmdlet/i
  const printed = readLaunchCommandOutput(
    output.readRecentTerminalOutput(run.terminalPtyId ?? '') ?? ''
  )
  return printed.split('\n').find((line) => line.includes(command) && refusal.test(line)) ?? null
}
