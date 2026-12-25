import type { GlobalSettings } from '../../settings/global-settings-types'
import type { TuiAgent } from '../catalog/tui-agent'
import { SHELL_SYNTAX } from '../../source-control/ai/generation/commit-message-prompt'
import { parseAgentCommand } from './agent-command-plan'

// Why: PowerShell sign-in resolves a bare program with `Get-Command`, which reads these as wildcards even quoted.
const PROGRAM_WILDCARD = /[*?[\]]/

/** Literal program and prefix; chat never evaluates shell syntax. Quoted program text is a literal path
 *  (`"C:\Program Files (x86)\…"`), but arguments refuse shell syntax even quoted. */
export function structuredAgentCommandPlan(command: string, platform?: NodeJS.Platform) {
  const input = command.trim()
  if (!input || /[\0\r\n$`]/.test(input)) {
    return null
  }
  const windowsPath = /^(?:["']?)(?:[A-Za-z]:[\\/]|\\\\)/.test(input)
  const parsed = parseAgentCommand(
    '',
    input,
    platform === 'win32' || windowsPath ? 'literal' : 'escape'
  )
  if (
    !parsed.ok ||
    parsed.env ||
    parsed.divergesFromShell ||
    parsed.binaryHasUnquotedShellSyntax ||
    PROGRAM_WILDCARD.test(parsed.binary) ||
    parsed.prefixArgs.some((token) => SHELL_SYNTAX.test(token))
  ) {
    return null
  }
  return { program: parsed.binary, prefixArgs: parsed.prefixArgs }
}

/** Terminal-backed chat skips the structured catalog when its launch command is customized. */
export function hasExplicitTuiLaunchCommand(
  settings: Partial<Pick<GlobalSettings, 'agentCmdOverrides'>> | null | undefined,
  agent: TuiAgent
): boolean {
  return Boolean(settings?.agentCmdOverrides?.[agent]?.trim())
}

/** Settings for one launch whose own command (a custom agent's) replaces the agent's Settings command. */
export function withLaunchCommandOverride<
  T extends Partial<Pick<GlobalSettings, 'agentCmdOverrides'>>
>(settings: T, agent: TuiAgent, launchCommand: string | undefined): T {
  return launchCommand
    ? { ...settings, agentCmdOverrides: { ...settings.agentCmdOverrides, [agent]: launchCommand } }
    : settings
}
