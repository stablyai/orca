import {
  quotePowerShellLiteral,
  quotePowerShellNativeArgument
} from '../../shell/launch/powershell-native-argument'
import type { TuiAgent } from '../catalog/tui-agent'
import { AGENT_PROMPT_FLAGS } from '../catalog/agent-prompt-flags'
import { CLAUDE_CLOUD_START_FLAG } from './claude-cloud-command'
import { isTuiAgent, TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'
import { unwrapAgentCommandSlice } from './agent-command-setup-prefix'
import { freshOmpPowerShellCallSlice } from './omp-fresh-launch'
import { POWERSHELL_PROGRAM_CALL_OPERATOR } from './powershell-call-operator'
import { tokenizeStartupCommand } from './tui-agent-startup-shell'

const POWERSHELL_HOST = /(?:^|[\\/])(?:powershell|pwsh)\.exe$/

/** Whether the line runs an `.exe`, or the agent's own name where no Orca function takes it.
 * Any other override can be a batch file, or an alias or script that reaches such a function and escapes twice.
 * A PowerShell host counts as one of those, since it runs a script. */
function runsAgentProgram(
  program: string,
  launchAgent: TuiAgent,
  escapingWrappers: readonly string[]
): boolean {
  const name = program.toLowerCase()
  return (
    (name.endsWith('.exe') && !POWERSHELL_HOST.test(name)) ||
    (name === TUI_AGENT_CONFIG[launchAgent].detectCmd && !escapingWrappers.includes(name))
  )
}

/** Whether the planner put a prompt last on the line, judged by the token it writes before one. */
function endsWithPrompt(tokens: readonly string[], launchAgent: TuiAgent): boolean {
  const config = TUI_AGENT_CONFIG[launchAgent]
  const mode = config.promptInjectionMode
  const marker = tokens.at(-2)
  if (mode === 'stdin-after-start' || mode === 'hermes-query') {
    return false
  }
  if (mode !== 'argv') {
    // `opencode run` takes its message after `--`.
    return marker === AGENT_PROMPT_FLAGS[mode] || (mode === 'flag-prompt' && marker === '--')
  }
  if (launchAgent === 'claude' && tokens.at(-1)?.startsWith(CLAUDE_CLOUD_START_FLAG)) {
    return true
  }
  // Pi and Droid prompts have no marker.
  return (
    !config.argvPromptSeparator ||
    config.argvPromptSeparatorDashPromptsOnly === true ||
    marker === config.argvPromptSeparator ||
    marker === config.draftPromptFlag
  )
}

/** Null when no quoting is safe; the unescaped literal then arrives whole but without its quotes. */
function quotePromptLiteral(prompt: string): string | null {
  if (!/\s/.test(prompt)) {
    return quotePowerShellNativeArgument(prompt)
  }
  // 5.1 adds outer quotes only for whitespace after an even number of `"`, so `"a b"` needs a leading space.
  const quotedBy51 = prompt.split('"').some((part, index) => index % 2 === 0 && /\s/.test(part))
  if (!quotedBy51 && /[&|<>()^]/.test(prompt)) {
    // Those outer quotes would flip cmd.exe's parity and expose these operators to a `.cmd` shim.
    return null
  }
  const trailingBackslashes = /(?<!\\)\\+$/.exec(prompt)?.[0] ?? ''
  // A space before the flag would make it part of a prompt.
  const flag = prompt.startsWith(CLAUDE_CLOUD_START_FLAG) ? CLAUDE_CLOUD_START_FLAG : ''
  const text = quotedBy51 ? prompt : `${flag} ${prompt.slice(flag.length)}`
  return quotePowerShellNativeArgument(`${text}${trailingBackslashes}`)
}

/** Windows PowerShell 5.1 passes `"` to native programs unescaped, which splits an agent's prompt (#61481).
 * Quote the prompt, which Orca puts last on the line, the way the program will parse it.
 * `escapingWrappers` names Orca's functions in the shell that runs the line; they escape their own arguments. */
export function escapeWindowsPowerShellPrompt(
  command: string,
  launchAgent: TuiAgent | undefined,
  escapingWrappers: readonly string[]
): string {
  if (!isTuiAgent(launchAgent)) {
    return command
  }
  const { start, end } =
    freshOmpPowerShellCallSlice(command) ?? unwrapAgentCommandSlice(command, 'powershell')
  const invocation = command.slice(start, end)
  const lineStart = start + (POWERSHELL_PROGRAM_CALL_OPERATOR.exec(invocation)?.[0].length ?? 0)
  const parsed = tokenizeStartupCommand(command.slice(lineStart, end), 'powershell')
  if (
    !parsed.ok ||
    parsed.tokens.length < 2 ||
    parsed.tokens.includes('--%') ||
    parsed.spans.some((span) => span.divergesFromShell) ||
    !runsAgentProgram(parsed.tokens[0], launchAgent, escapingWrappers) ||
    !endsWithPrompt(parsed.tokens, launchAgent)
  ) {
    return command
  }
  const prompt = parsed.tokens.at(-1) ?? ''
  const span = parsed.spans.at(-1)
  if (!span || !/"|\\$/.test(prompt)) {
    return command
  }
  const promptStart = lineStart + span.start
  const promptEnd = lineStart + span.end
  if (command.slice(promptStart, promptEnd) !== quotePowerShellLiteral(prompt)) {
    return command
  }
  const literal = quotePromptLiteral(prompt)
  return literal === null
    ? command
    : command.slice(0, promptStart) + literal + command.slice(promptEnd)
}
