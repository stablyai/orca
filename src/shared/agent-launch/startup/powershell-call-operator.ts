import type { AgentStartupShell } from './tui-agent-startup-shell'

/** PowerShell's `&` call operator before a program at the start of a line, with the spaces around it.
 * A `{` script block (the Codex image wrapper) is not a program, so it never matches. */
export const POWERSHELL_PROGRAM_CALL_OPERATOR = /^[ \t]*&[ \t]+(?![ \t{])/

/** PowerShell reads a quoted first word as a string value, so a quoted program path runs only after `&`.
 * Pass the caller's explicit shell: an unknown shell must not get PowerShell syntax from the win32 fallback. */
export function withPowerShellCallOperator(
  command: string,
  shell: AgentStartupShell | undefined
): string {
  return shell === 'powershell' && /^\s*['"]/.test(command) ? `& ${command.trimStart()}` : command
}

/** Last planner step, so steps that parse the head (terminal input args, Hermes, OMP) see the program, not `&`. */
export function withPlanPowerShellCallOperator<Plan extends { launchCommand: string }>(
  plan: Plan | null,
  shell: AgentStartupShell | undefined
): Plan | null {
  return plan && { ...plan, launchCommand: withPowerShellCallOperator(plan.launchCommand, shell) }
}

/** Index of the program token: 1 past PowerShell's `&` call operator, otherwise 0. */
export function startupProgramTokenIndex(
  tokens: readonly string[],
  shell: AgentStartupShell
): number {
  return shell === 'powershell' && tokens[0] === '&' ? 1 : 0
}
