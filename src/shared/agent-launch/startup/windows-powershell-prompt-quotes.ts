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
import { quoteStartupArg, tokenizeStartupCommand } from './tui-agent-startup-shell'

const POWERSHELL_HOST = /(?:^|[\\/])(?:powershell|pwsh)\.exe$/
const CMD_SHIM_PROGRAM = /\.(?:bat|cmd)$/i
const CMD_SHIM_OPERATOR_RE = /[%&|<>^(),;=\r\n]/
const CMD_COMMAND_LINE_MAX_CHARS = 8191

type WindowsPowerShellExecutable = 'powershell.exe' | 'pwsh.exe'

/** Classifies whether the line runs an `.exe`, a `.bat`/`.cmd` shim, or the agent's bare name
 *  where no Orca wrapper escapes its arguments. Any other override may be a script/alias reaching a wrapper. */
function classifyAgentProgram(
  program: string,
  launchAgent: TuiAgent,
  escapingWrappers: readonly string[]
): 'exe' | 'cmd' | 'bare' | null {
  const name = program.toLowerCase()
  if (name.endsWith('.exe') && !POWERSHELL_HOST.test(name)) {
    return 'exe'
  }
  if (CMD_SHIM_PROGRAM.test(name)) {
    return 'cmd'
  }
  if (name === TUI_AGENT_CONFIG[launchAgent].detectCmd && !escapingWrappers.includes(name)) {
    return 'bare'
  }
  return null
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

/** `<flag>=` when the line's last token joins a prompt/draft flag to a dash-leading value. */
function joinedPromptFlag(tokens: readonly string[], launchAgent: TuiAgent): string {
  const {
    promptInjectionMode: mode,
    flagPromptDashForm,
    draftPromptFlag
  } = TUI_AGENT_CONFIG[launchAgent]
  const flag =
    mode === 'flag-prompt-interactive' || mode === 'flag-interactive'
      ? flagPromptDashForm === 'leading-space'
        ? undefined
        : AGENT_PROMPT_FLAGS[mode]
      : draftPromptFlag
  const prev = tokens.at(-2)
  return flag && prev !== '--' && prev !== flag && tokens.at(-1)?.startsWith(`${flag}=-`)
    ? `${flag}=`
    : ''
}

/** Null when no quoting is safe; the unescaped literal then arrives whole but without its quotes.
 *  Padding goes after `joinedFlag`: a space before it would make the option plain text. */
function quotePromptLiteral(prompt: string, joinedFlag: string): string | null {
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
  return quotePowerShellNativeArgument(
    `${joinedFlag}${quotedBy51 ? '' : ' '}${prompt.slice(joinedFlag.length)}${trailingBackslashes}`
  )
}

function isDotNetWhiteSpace(ch: string): boolean {
  // .NET Char.IsWhiteSpace includes U+0085 (NEL) and excludes U+FEFF (BOM), unlike JS /\s/.
  return ch !== '\uFEFF' && (ch === '\u0085' || /\s/.test(ch))
}

/** Matches PowerShell 6+ `NeedQuotes`: skips `\"` when tracking quote parity, so a backslash
 *  before a quote or `%` followed by .NET whitespace causes pwsh to add an outer quote pair that flips cmd.exe parity. */
function pwshNeedQuotes(value: string): boolean {
  let inQuotes = false
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (ch === '"' && value[i - 1] !== '\\') {
      inQuotes = !inQuotes
    } else if (!inQuotes && isDotNetWhiteSpace(ch)) {
      return true
    }
  }
  return false
}

function cmdShimPromptLiteral(
  prompt: string,
  joinedFlag: string,
  shell: WindowsPowerShellExecutable
): string {
  // cmd.exe cannot receive raw CR/LF in argv; normalize newlines to spaces before cmd-safe quoting.
  const normalized = prompt.replace(/[\r\n]+/g, ' ')
  const quoted = quoteStartupArg(normalized, 'cmd')
  if (shell === 'pwsh.exe' && pwshNeedQuotes(quoted)) {
    const padded = `${joinedFlag} ${normalized.slice(joinedFlag.length)} `
    // Strip the outer quotes so pwsh's own outer pair completes the balanced cmd.exe quoting.
    return quotePowerShellLiteral(quoteStartupArg(padded, 'cmd').slice(1, -1))
  }
  return quotePowerShellLiteral(quoted)
}

/** Quotes an Orca-built PowerShell agent prompt for Windows PowerShell 5.1 (`\"` for `.exe`) and for
 *  `.bat`/`.cmd` shims across both `powershell.exe` and `pwsh.exe` (whose default `Windows` mode uses
 *  legacy `cmd.exe` passing for batch shims). `escapingWrappers` names Orca functions that escape themselves. */
export function escapeWindowsPowerShellPrompt(
  command: string,
  launchAgent: TuiAgent | undefined,
  escapingWrappers: readonly string[],
  shell: WindowsPowerShellExecutable = 'powershell.exe'
): string {
  if (!isTuiAgent(launchAgent)) {
    return command
  }
  const { start, end } =
    freshOmpPowerShellCallSlice(command) ?? unwrapAgentCommandSlice(command, 'powershell')
  const invocation = command.slice(start, end)
  const lineStart = start + (POWERSHELL_PROGRAM_CALL_OPERATOR.exec(invocation)?.[0].length ?? 0)
  const parsed = tokenizeStartupCommand(command.slice(lineStart, end), 'powershell')
  const joinedFlag = parsed.ok ? joinedPromptFlag(parsed.tokens, launchAgent) : ''
  if (
    !parsed.ok ||
    parsed.tokens.length < 2 ||
    parsed.tokens.includes('--%') ||
    parsed.spans.some((span) => span.divergesFromShell) ||
    !(joinedFlag || endsWithPrompt(parsed.tokens, launchAgent))
  ) {
    return command
  }
  const targetKind = classifyAgentProgram(parsed.tokens[0], launchAgent, escapingWrappers)
  if (!targetKind) {
    return command
  }
  const prompt = parsed.tokens.at(-1) ?? ''
  const span = parsed.spans.at(-1)
  if (!span) {
    return command
  }
  const promptStart = lineStart + span.start
  const promptEnd = lineStart + span.end
  const rawLiteral = quotePowerShellLiteral(prompt)
  if (command.slice(promptStart, promptEnd) !== rawLiteral) {
    return command
  }
  const needs51Quote = shell === 'powershell.exe' && /"|\\$/.test(prompt)
  const hasCmdOperator = CMD_SHIM_OPERATOR_RE.test(prompt.slice(joinedFlag.length))

  if (targetKind === 'exe') {
    if (!needs51Quote) {
      return command
    }
    const literal = quotePromptLiteral(prompt, joinedFlag)
    return literal === null
      ? command
      : command.slice(0, promptStart) + literal + command.slice(promptEnd)
  }

  if (targetKind === 'cmd') {
    if (!hasCmdOperator && !/"|\\$/.test(prompt)) {
      return command
    }
    const cmdLiteral = cmdShimPromptLiteral(prompt, joinedFlag, shell)
    const replacement =
      shell === 'pwsh.exe'
        ? `$(& { Set-StrictMode -Off; if ($PSNativeCommandArgumentPassing -eq 'Standard') { ${rawLiteral} } else { ${cmdLiteral} } })`
        : cmdLiteral
    return command.slice(0, promptStart) + replacement + command.slice(promptEnd)
  }

  // Bare agent command: only branch at runtime when cmd.exe operators/metacharacters are present.
  const fallbackLiteral = needs51Quote
    ? (quotePromptLiteral(prompt, joinedFlag) ?? rawLiteral)
    : rawLiteral
  if (!hasCmdOperator) {
    return fallbackLiteral === rawLiteral
      ? command
      : command.slice(0, promptStart) + fallbackLiteral + command.slice(promptEnd)
  }
  const cmdLiteral = cmdShimPromptLiteral(prompt, joinedFlag, shell)
  // cmd.exe cannot execute lines above 8,191 chars, so skip duplicating huge prompts past the 32k env budget.
  if (cmdLiteral.length > CMD_COMMAND_LINE_MAX_CHARS) {
    return fallbackLiteral === rawLiteral
      ? command
      : command.slice(0, promptStart) + fallbackLiteral + command.slice(promptEnd)
  }
  const programLiteral = quotePowerShellLiteral(parsed.tokens[0])
  const runtimeReplacement = `$(& { Set-StrictMode -Off; $c = Get-Command ${programLiteral} -ErrorAction SilentlyContinue | Select-Object -First 1; $s = if ($c.ResolvedCommand) { $c.ResolvedCommand.Source } else { $c.Source }; if ($PSNativeCommandArgumentPassing -ne 'Standard' -and $s -match '\\.(bat|cmd)$') { ${cmdLiteral} } else { ${fallbackLiteral} } })`
  return command.slice(0, promptStart) + runtimeReplacement + command.slice(promptEnd)
}
