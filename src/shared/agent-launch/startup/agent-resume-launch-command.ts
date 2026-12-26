import { polytokenResumeCommand } from './polytoken-launch-command'
import type { ResumableTuiAgent } from '../../agent-session/lifecycle/agent-session-resume'
import { agentRequiredValueOptions } from '../../agent-session/options/launch/agent-session-option-agent-args'
import { findAgentExecutableIndex, isAgentExecutableToken } from './agent-executable-args'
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
  keepForkArg = false,
  configuredCommand?: string
): string | undefined {
  const argv = resumeArgv.slice(1)
  if (agent === 'polytoken') {
    return polytokenResumeCommand(baseCommand, argv, shell, configuredCommand)
  }
  if (agent === 'claude') {
    return buildClaudeResumeLaunchCommand(baseCommand, argv, shell, keepForkArg)
  }
  const resumeArgs = argv.map((arg) => quoteStartupArg(arg, shell)).join(' ')
  return resumeArgs ? `${baseCommand} ${resumeArgs}` : baseCommand
}

/** Replace stale Claude resume/continue selectors with one authoritative session (#12982). Unknown tokenization/executable positions keep append-only behavior; splice source spans so other bytes retain their original quoting. */
export function buildClaudeResumeLaunchCommand(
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
