import type { ResumableTuiAgent } from '../../agent-session/lifecycle/agent-session-resume'
import { agentRequiredValueOptions } from '../../agent-session/options/launch/agent-session-option-agent-args'
import {
  analyzeAgentChoiceWords,
  permissionOptionInventory
} from '../permissions/agent-permission-args'
import {
  findAgentExecutableIndex,
  isAgentExecutableToken,
  withArgsBeforeAgentTerminator
} from './agent-executable-args'
import { reconcileHermesResumeProfile } from './hermes-resume-profile'
import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'

function isClaudeResumeSelector(token: string): boolean {
  if (token === '--fork-session' || token === '--session-id' || token.startsWith('--session-id=')) {
    return true
  }
  if (token === '--resume' || token.startsWith('--resume=')) {
    return true
  }
  if (token === '--continue' || token.startsWith('--continue=')) {
    return true
  }
  // Joined -rID is ambiguous with dash-leading option values such as --agent -review; strip only exact selector shapes and append otherwise.
  return token === '-r' || token.startsWith('-r=') || token === '-c' || token.startsWith('-c=')
}

/** Accept claude only in command position (start, wrapper --, PowerShell &, or POSIX assignments); path-shaped arguments cannot claim execution. */
export function findClaudeExecutableIndex(
  tokens: readonly string[],
  shell: AgentStartupShell
): number {
  return findAgentExecutableIndex(tokens, shell, (token) =>
    isAgentExecutableToken(token, ['claude'])
  )
}

export function buildAgentResumeLaunchCommand(
  agent: ResumableTuiAgent,
  baseCommand: string,
  resumeArgv: readonly string[],
  shell: AgentStartupShell,
  keepForkArg = false
): string {
  const argv = resumeArgv.slice(1)
  if (agent === 'claude') {
    return buildClaudeResumeLaunchCommand(baseCommand, argv, shell, keepForkArg)
  }
  const hermesCommand =
    agent === 'hermes' && argv[0] === '-p'
      ? reconcileHermesResumeProfile(baseCommand, argv[1], shell)
      : null
  const resumeArgs = (hermesCommand ? argv.slice(2) : argv)
    .map((arg) => quoteStartupArg(arg, shell))
    .join(' ')
  if (!resumeArgs) {
    return baseCommand
  }
  if (agent === 'gajae-code') {
    const spliced = withArgsBeforeAgentTerminator(
      baseCommand,
      shell,
      (tokens) =>
        findAgentExecutableIndex(tokens, shell, (token) => isAgentExecutableToken(token, ['gjc']), {
          allowPosixEnvPrefix: true
        }),
      ` ${resumeArgs}`,
      agent,
      undefined,
      true
    )
    if (spliced !== null) {
      return spliced
    }
  }
  const command =
    agent === 'codex' ? withoutCodexResumeLast(baseCommand, shell) : (hermesCommand ?? baseCommand)
  return `${command} ${resumeArgs}`
}

function withoutCodexResumeLast(command: string, shell: AgentStartupShell): string {
  const parsed = tokenizeStartupCommand(command, shell)
  if (!parsed.ok || !parsed.tokens.includes('--last')) {
    return command
  }
  const { tokens, spans } = parsed
  const executable = findAgentExecutableIndex(tokens, shell, (token) =>
    isAgentExecutableToken(token, ['codex'])
  )
  if (executable === -1 || !/^[ \t]*$/.test(command.slice(spans.at(-1)!.end))) {
    return command
  }
  for (const [index, span] of spans.entries()) {
    if (!/^[ \t]*$/.test(command.slice(spans[index - 1]?.end ?? 0, span.start))) {
      return command
    }
    const raw = command.slice(span.start, span.end)
    if (shell === 'powershell' && index === 0 && index < executable && raw === '&') {
      continue
    }
    if (
      span.divergesFromShell ||
      span.shellExpands ||
      span.unquotedShellSyntax ||
      (index < executable && !(shell === 'posix' && /^[A-Za-z_][A-Za-z0-9_]*=/.test(raw)))
    ) {
      return command
    }
  }
  // The first word outside known root options can name the subcommand. A prompt or wrapper can't.
  const inventory = permissionOptionInventory('codex')
  const root = analyzeAgentChoiceWords('codex', tokens.slice(executable + 1), inventory)
  const resume = executable + 1 + root.roles.indexOf('uncertain')
  if (resume <= executable || tokens[resume] !== 'resume') {
    return command
  }
  inventory.switches.add('--last')
  const resumeOptions = tokens.slice(resume + 1)
  const tail = analyzeAgentChoiceWords('codex', resumeOptions, inventory).roles
  const lastOption = tail.indexOf('option:--last')
  if (
    lastOption === -1 ||
    lastOption !== tail.lastIndexOf('option:--last') ||
    tail.some((role, index) => {
      const option = resumeOptions[index]
      return (
        !/^(option|value):/.test(role) ||
        (inventory.values.has(option) && tail[index + 1] !== `value:${option}`)
      )
    })
  ) {
    return command
  }
  const last = resume + 1 + lastOption
  return (
    command.slice(0, spans[resume - 1].end) +
    command.slice(spans[resume].end, spans[last - 1].end) +
    command.slice(spans[last].end)
  )
}

/** Replace stale Claude resume/continue selectors with one authoritative session (#12982). Unknown tokenization/executable positions keep append-only behavior; splice source spans so other bytes retain their original quoting. */
function buildClaudeResumeLaunchCommand(
  baseCommand: string,
  resumeArgs: readonly string[],
  shell: AgentStartupShell,
  keepForkArg = false
): string {
  const quotedResume = resumeArgs.map((arg) => quoteStartupArg(arg, shell)).join(' ')
  if (!quotedResume) {
    return baseCommand
  }
  const appended = `${baseCommand} ${quotedResume}`
  const tokenized = tokenizeStartupCommand(baseCommand, shell)
  if (!tokenized.ok) {
    return appended
  }
  const { tokens, spans } = tokenized
  const claudeIndex = findClaudeExecutableIndex(tokens, shell)
  if (claudeIndex === -1) {
    return appended
  }
  // Splicing requires the entire base to match shell semantics, including gaps/executable; only a leading PowerShell call operator is safe divergence.
  for (let i = 0; i <= tokens.length; i += 1) {
    const gapStart = i === 0 ? 0 : spans[i - 1].end
    const gapEnd = i === tokens.length ? baseCommand.length : spans[i].start
    if (!/^[ \t]*$/.test(baseCommand.slice(gapStart, gapEnd))) {
      return appended
    }
    if (i === tokens.length) {
      break
    }
    // Bare PowerShell --% passes appended quotes literally; quoted variants before parameters already mangle the base.
    if (shell === 'powershell' && baseCommand.slice(spans[i].start, spans[i].end) === '--%') {
      return appended
    }
    if (spans[i].divergesFromShell) {
      const isCallOperator = shell === 'powershell' && i === 0 && tokens[i] === '&'
      if (!isCallOperator) {
        return appended
      }
    }
  }
  const cuts: { start: number; end: number }[] = []
  const required = agentRequiredValueOptions('claude')
  let terminatorStart: number | null = null
  for (let i = claudeIndex + 1; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (token === '--') {
      // Keep selectors before Claude's -- terminator; preserve source spans instead of the launch builder's re-quoting.
      terminatorStart = spans[i].start
      break
    }
    if (!isClaudeResumeSelector(token) || (keepForkArg && token === '--fork-session')) {
      if (required.includes(token)) {
        i += 1
      }
      continue
    }
    // Absorb preceding whitespace without touching the prior token's possibly escaped final space.
    let start = spans[i].start
    while (start > spans[i - 1].end && ' \t'.includes(baseCommand[start - 1])) {
      start -= 1
    }
    let end = spans[i].end
    const next = tokens[i + 1]
    if (
      (token === '--resume' || token === '-r' || token === '--session-id') &&
      next !== undefined &&
      !next.startsWith('-')
    ) {
      // A stale session locator rides along with its selector.
      end = spans[i + 1].end
      i += 1
    }
    cuts.push({ start, end })
  }
  let result = baseCommand
  if (terminatorStart !== null) {
    result = `${result.slice(0, terminatorStart)}${quotedResume} ${result.slice(terminatorStart)}`
  }
  for (let i = cuts.length - 1; i >= 0; i -= 1) {
    result = `${result.slice(0, cuts[i].start)}${result.slice(cuts[i].end)}`
  }
  return terminatorStart !== null ? result : `${result} ${quotedResume}`
}
