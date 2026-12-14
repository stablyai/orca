import { quotePowerShellLiteral } from '../../shell/launch/powershell-native-argument'
import { unwrapAgentCommandSlice } from './agent-command-setup-prefix'
import { freshOmpPowerShellCallSlice } from './omp-fresh-launch'
import { POWERSHELL_PROGRAM_CALL_OPERATOR } from './powershell-call-operator'
import { tokenizeStartupCommand } from './tui-agent-startup-shell'

// Orca's own `claude` and `codex` functions already escape their arguments.
const ESCAPING_WRAPPERS = new Set(['claude', 'codex'])

/** Windows PowerShell 5.1 passes `"` to native programs unescaped, which splits an agent's prompt (#61481).
 * Quote the prompt, the last argument of the line Orca builds, the way the program will parse it. */
export function escapeWindowsPowerShellPrompt(command: string): string {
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
    ESCAPING_WRAPPERS.has(parsed.tokens[0].toLowerCase())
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
