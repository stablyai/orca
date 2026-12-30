import { quotePowerShellLiteral } from '../../shell/launch/powershell-native-argument'
import { hasControlByte } from '../../shell/launch/startup-command-submission'
import { AGENT_PROMPT_FLAGS } from '../catalog/agent-prompt-flags'
import type { CustomTerminalAgent } from '../catalog/custom-terminal-agent'
import { inlineAgentDraftFitsPlatform } from './agent-draft-platform-limit'
import { withPowerShellCallOperator } from './powershell-call-operator'
import { structuredAgentCommandPlan } from './tui-agent-launch-command-override'
import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'

export type CustomTerminalStartupPlan =
  | { ok: true; command: string; env?: Record<string, string> }
  | { ok: false; error: string }

function hasPosixLineControl(line: string): boolean {
  for (let index = 0; index < line.length; index++) {
    const code = line.charCodeAt(index)
    if ((code < 0x20 && line[index] !== '\n') || code === 0x7f) {
      return true
    }
  }
  return false
}

const CMD_STARTUP_LINE_MAX_CHARS = 8191

function buildPowerShellNativeCall(programLiteral: string, tokens: readonly string[]): string {
  if (tokens.length === 0) {
    return `& ${programLiteral}`
  }
  const literalArgs = tokens.map(quotePowerShellLiteral).join(', ')
  // PowerShell scripts/functions take raw tokens; native targets and npm-style .ps1 shims (with sibling .cmd) get __OrcaEscapeNativeArgs escaping.
  return `& { $p = ${programLiteral}; $t = @(${literalArgs}); $c = Get-Command $p -ErrorAction SilentlyContinue | Select-Object -First 1; $s = $c -and ($c.CommandType -in @('Function','Cmdlet','Alias') -or ($c.Source -like '*.ps1' -and -not [IO.File]::Exists([IO.Path]::ChangeExtension($c.Source, '.cmd')))); $a = if ($s) { $t } else { @(__OrcaEscapeNativeArgs $p $t) }; & $p @a }`
}

export function buildCustomTerminalStartupPlan(args: {
  entry: CustomTerminalAgent
  prompt?: string
  platform: NodeJS.Platform
  shell: AgentStartupShell
}): CustomTerminalStartupPlan {
  const { entry, shell, platform } = args
  const trimmedPrompt = args.prompt?.trim() ?? ''
  const commandPlan = structuredAgentCommandPlan(entry.command.trim(), platform)
  if (!commandPlan || commandPlan.prefixArgs.length > 0) {
    return { ok: false, error: 'Custom terminal command must be a single program path or name.' }
  }
  let argTokens: string[] = []
  let argSuffix = ''
  if (entry.args?.trim()) {
    const tokenized = tokenizeStartupCommand(entry.args.trim(), shell)
    if (!tokenized.ok) {
      return { ok: false, error: `Arguments are invalid: ${tokenized.error}` }
    }
    argTokens = tokenized.tokens
    argSuffix = tokenized.tokens.map((token) => quoteStartupArg(token, shell)).join(' ')
  }

  const promptTokens: string[] = []
  let promptSuffix = ''
  if (trimmedPrompt) {
    if (entry.promptInjectionMode === 'flag-prompt-interactive') {
      promptTokens.push(AGENT_PROMPT_FLAGS['flag-prompt-interactive'])
    }
    promptTokens.push(trimmedPrompt)
    if (shell !== 'powershell') {
      const quotedPrompt = quoteStartupArg(trimmedPrompt, shell)
      promptSuffix =
        entry.promptInjectionMode === 'flag-prompt-interactive'
          ? `${AGENT_PROMPT_FLAGS['flag-prompt-interactive']} ${quotedPrompt}`
          : quotedPrompt
    }
  }

  const program = quoteStartupArg(commandPlan.program, shell)
  const rawLine =
    shell === 'powershell'
      ? buildPowerShellNativeCall(quotePowerShellLiteral(commandPlan.program), [
          ...argTokens,
          ...promptTokens
        ])
      : [program, argSuffix, promptSuffix].filter(Boolean).join(' ')

  if (shell === 'posix' && rawLine.includes('\t')) {
    return {
      ok: false,
      error:
        'Tab characters in prompts or arguments cannot be typed safely on a POSIX startup line. Replace tabs with spaces or put the text in a file.'
    }
  }
  if (shell === 'cmd' && /[\r\n]/.test(rawLine)) {
    return {
      ok: false,
      error:
        'Newlines in prompts or arguments cannot be typed on a cmd startup line. Put multi-line input in a script file instead.'
    }
  }
  if (shell === 'cmd' && rawLine.length > CMD_STARTUP_LINE_MAX_CHARS) {
    return {
      ok: false,
      error:
        "The startup command exceeds cmd.exe's 8,191-character line limit. Shorten Arguments or prompt."
    }
  }
  const unsafeControl = shell === 'posix' ? hasPosixLineControl(rawLine) : hasControlByte(rawLine)
  if (unsafeControl || !inlineAgentDraftFitsPlatform({ command: rawLine, platform })) {
    return {
      ok: false,
      error:
        'The command or prompt contains unsupported control characters or exceeds the startup line length limit.'
    }
  }

  const command = withPowerShellCallOperator(rawLine, shell)
  return {
    ok: true,
    command,
    ...(entry.env && Object.keys(entry.env).length ? { env: { ...entry.env } } : {})
  }
}
