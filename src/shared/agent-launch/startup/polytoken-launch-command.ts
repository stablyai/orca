import {
  extractExecutableToken,
  isSafeExecutableBasename,
  isSafeOverrideExecutableToken
} from '../installation/managed-agent-command-token'
import { polytokenSubcommandIndex } from '../../agent-status/process/polytoken-command'
import {
  findAgentExecutableIndex,
  isAgentExecutableToken,
  parseSafeAgentInvocation,
  unwrapAgentCommandSlice
} from './agent-executable-args'
import { quoteStartupArg, type AgentStartupShell } from './tui-agent-startup-shell'

export function polytokenOverrideExecutable(command: string): string | null {
  const input = command.trim()
  const { start, end } = unwrapAgentCommandSlice(input, 'posix')
  return extractExecutableToken(input.slice(start, end), { platform: 'linux' })
}

function parsePolytokenCommand(base: string, shell: AgentStartupShell, override?: string) {
  const executable = shell === 'posix' && override ? polytokenOverrideExecutable(override) : null
  return parseSafeAgentInvocation(base, shell, (tokens, target) =>
    findAgentExecutableIndex(
      tokens,
      target,
      (token) =>
        isAgentExecutableToken(token, ['polytoken']) ||
        (token.startsWith('/') && isSafeOverrideExecutableToken(token)) ||
        (token === executable &&
          isSafeExecutableBasename(token) &&
          !token.startsWith('-') &&
          token !== '.' &&
          token !== '..')
    )
  )
}

export function polytokenLaunchCommand(base: string, shell: AgentStartupShell): string {
  const invocation = parsePolytokenCommand(base, shell, base)
  if (!invocation) {
    return base
  }
  const {
    parsed: { tokens, spans },
    head,
    start
  } = invocation
  if (polytokenSubcommandIndex(tokens, head) !== tokens.length) {
    return base
  }
  const end = start + spans[tokens.length - 1].end
  return `${base.slice(0, end)} new${base.slice(end)}`
}

// continue is a sibling of new, not a flag. Never replay a prompt or --no-attach.
export function polytokenResumeCommand(
  base: string,
  args: readonly string[],
  shell: AgentStartupShell,
  override?: string
): string | undefined {
  const id = args[1]
  if (!id) {
    return undefined
  }
  const resume = `continue ${quoteStartupArg(id, shell)}`
  const invocation = parsePolytokenCommand(base, shell, override)
  if (!invocation) {
    return undefined
  }
  const {
    parsed: { tokens, spans },
    start,
    inner,
    head
  } = invocation
  const index = polytokenSubcommandIndex(tokens, head)
  if (
    index > tokens.length ||
    (index < tokens.length && !['new', 'continue', 'attach'].includes(tokens[index]))
  ) {
    return undefined
  }
  const kept: string[] = []
  for (let i = index + 1; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === '--sessions-dir' || token === '--log-dir') {
      if (!tokens[i + 1]) {
        return undefined
      }
      kept.push(inner.slice(spans[i].start, spans[i + 1].end))
      i++
    } else if (token.startsWith('--sessions-dir=') || token.startsWith('--log-dir=')) {
      kept.push(inner.slice(spans[i].start, spans[i].end))
    } else if (
      [
        '--prompt',
        '--model',
        '--facet',
        '--skills-dir',
        '--facets-dir',
        '--subagents-dir'
      ].includes(token)
    ) {
      i++
    }
  }
  const prefix = base.slice(0, start + spans[index - 1].end)
  return [prefix, resume, ...kept].join(' ') + base.slice(start + inner.length)
}
