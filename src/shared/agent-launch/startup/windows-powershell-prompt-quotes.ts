import {
  quotePowerShellLiteral,
  quotePowerShellNativeArgument
} from '../../shell/launch/powershell-native-argument'
import type { TuiAgent } from '../catalog/tui-agent'
import { AGENT_PROMPT_FLAGS } from '../catalog/agent-prompt-flags'
import { isTuiAgent, TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'
import { unwrapAgentCommandSlice } from './agent-command-setup-prefix'
import { freshOmpPowerShellCallSlice } from './omp-fresh-launch'
import { POWERSHELL_PROGRAM_CALL_OPERATOR } from './powershell-call-operator'
import { tokenizeStartupCommand } from './tui-agent-startup-shell'

function mayRunEscapingWrapper(
  program: string,
  launchAgent: TuiAgent,
  escapingWrappers: readonly string[]
): boolean {
  // A bare override such as `cx` can be the user's alias for the wrapped name.
  return escapingWrappers.includes(launchAgent)
    ? !/[\\/]|\.(?:exe|cmd|bat|ps1)$/i.test(program)
    : escapingWrappers.includes(program.toLowerCase())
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
  // Pi and Droid prompts have no marker.
  return (
    !config.argvPromptSeparator ||
    config.argvPromptSeparatorDashPromptsOnly === true ||
    marker === config.argvPromptSeparator ||
    marker === config.draftPromptFlag
  )
}

/** Null when no quoting is safe; the unescaped literal then arrives whole but without its quotes. */
function quotePromptLiteral(prompt: string, batchProgram: boolean): string | null {
  if (batchProgram) {
    // `""` keeps cmd.exe's quote parity, so `&` and `|` in the prompt stay quoted.
    const doubled = prompt.replace(/(?<!\\)(\\*)("|$)/g, '$1$1$2$2')
    return quotePowerShellLiteral(`"${doubled}"`)
  }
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
  return quotePowerShellNativeArgument(`${quotedBy51 ? '' : ' '}${prompt}${trailingBackslashes}`)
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
    mayRunEscapingWrapper(parsed.tokens[0], launchAgent, escapingWrappers) ||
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
  const literal = quotePromptLiteral(prompt, /\.(?:cmd|bat)$/i.test(parsed.tokens[0]))
  return literal === null
    ? command
    : command.slice(0, promptStart) + literal + command.slice(promptEnd)
}
