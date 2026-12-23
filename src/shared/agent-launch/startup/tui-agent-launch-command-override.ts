import type { GlobalSettings } from '../../settings/global-settings-types'
import type { TuiAgent } from '../catalog/tui-agent'
import { SHELL_SYNTAX } from '../../source-control/ai/generation/commit-message-prompt'
import { withoutBlockedFullAccessWords } from '../permissions/agent-full-access-args'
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

/** The Command setting as a chat may run it: a team's rule drops the flags that grant full access. */
export function allowedAgentCommandPlan(
  agent: TuiAgent,
  settings: Partial<Pick<GlobalSettings, 'agentCmdOverrides'>> | null | undefined,
  platform: NodeJS.Platform = process.platform
) {
  const plan = structuredAgentCommandPlan(settings?.agentCmdOverrides?.[agent] ?? '', platform)
  return (
    plan && {
      ...plan,
      prefixArgs: withoutBlockedFullAccessWords(agent, plan.prefixArgs, plan.program)
    }
  )
}

/** Terminal-backed chat skips the structured catalog when its launch command is customized. */
export function hasExplicitTuiLaunchCommand(
  settings: Partial<Pick<GlobalSettings, 'agentCmdOverrides'>> | null | undefined,
  agent: TuiAgent
): boolean {
  return Boolean(settings?.agentCmdOverrides?.[agent]?.trim())
}
