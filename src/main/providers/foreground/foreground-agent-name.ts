import { TUI_AGENT_CONFIG, isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { recognizeAgentProcess } from '#shared/agent-status/process/agent-process-recognition'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import { isWslShellName } from '#shared/shell/launch/local-windows-terminal-runtime'

export function classifyForeground(foregroundProcess: string | null): {
  nonShellForeground: boolean
  ordinaryForeground: string | null
} {
  const nonShellForeground = foregroundProcess !== null && !isShellProcess(foregroundProcess)
  return {
    nonShellForeground,
    // Agent-only evidence must not erase an ordinary foreground command.
    ordinaryForeground:
      nonShellForeground && !recognizeAgentProcess(foregroundProcess) ? foregroundProcess : null
  }
}

/** A hidden WSL guest (wsl.exe or no Windows-visible name) still names the agent its positive guest proof verified. */
export function revealWslHiddenAgentProcess(
  foregroundProcess: string | null,
  verifiedForegroundAgent: TerminalAgent | null | undefined,
  isWslPane: boolean
): string | null {
  if (
    !isWslPane ||
    !verifiedForegroundAgent ||
    !isTuiAgent(verifiedForegroundAgent) ||
    (foregroundProcess !== null && !isWslShellName(foregroundProcess))
  ) {
    return foregroundProcess
  }
  return TUI_AGENT_CONFIG[verifiedForegroundAgent].expectedProcess
}

export function applyWslHiddenAgentProcess(
  foregroundProcess: string | null,
  result: { verifiedForegroundAgent?: TerminalAgent | null },
  isWslPane: boolean
): { foregroundProcess: string | null; verifiedForegroundAgent?: TerminalAgent | null } {
  return {
    foregroundProcess: revealWslHiddenAgentProcess(
      foregroundProcess,
      result.verifiedForegroundAgent,
      isWslPane
    ),
    ...result
  }
}
