import { quotePowerShellLiteral } from '../../shell/launch/powershell-native-argument'
import type { TuiAgent } from '../catalog/tui-agent'
import { AGENT_PROMPT_FLAGS } from '../catalog/agent-prompt-flags'
import { isTuiAgent, TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'
import { unwrapAgentCommandSlice } from './agent-command-setup-prefix'
import { freshOmpPowerShellCallSlice } from './omp-fresh-launch'
import { POWERSHELL_PROGRAM_CALL_OPERATOR } from './powershell-call-operator'
import { tokenizeStartupCommand } from './tui-agent-startup-shell'

// Orca's own `claude` and `codex` functions already escape their arguments.
const ESCAPING_WRAPPERS = new Set(['claude', 'codex'])

function mayRunEscapingWrapper(program: string, launchAgent: TuiAgent): boolean {
  // A bare override such as `cx` can be the user's alias for the wrapped name.
  return ESCAPING_WRAPPERS.has(launchAgent)
    ? !/[\\/]|\.(?:exe|cmd|bat|ps1)$/i.test(program)
    : ESCAPING_WRAPPERS.has(program.toLowerCase())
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

/** Windows PowerShell 5.1 passes `"` to native programs unescaped, which splits an agent's prompt (#61481).
 * Quote the prompt, which Orca puts last on the line, the way the program will parse it. */
export function escapeWindowsPowerShellPrompt(
  command: string,
  launchAgent: TuiAgent | undefined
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
    mayRunEscapingWrapper(parsed.tokens[0], launchAgent) ||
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
  // Why the second branch: it consumes a run that needs no doubling, so a long one is scanned once.
  const quoted = prompt.replace(/(\\*)("|$)|\\+/g, (run, slashes, quote) =>
    quote === undefined ? run : slashes + slashes + quote + quote
  )
  return (
    command.slice(0, promptStart) + quotePowerShellLiteral(`"${quoted}"`) + command.slice(promptEnd)
  )
}
