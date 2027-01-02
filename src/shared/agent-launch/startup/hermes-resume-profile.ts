import {
  findAgentExecutableIndex,
  isAgentExecutableToken,
  parseSafeAgentInvocation
} from './agent-executable-args'
import { HERMES_PROFILE_NAME } from './hermes-profile'
import type { AgentStartupShell } from './tui-agent-startup-shell'

// These common Hermes flags cannot consume a following profile selector as their value.
const HERMES_SWITCHES = new Set([
  '--tui',
  '--cli',
  '--native',
  '--tui-native',
  '--dev',
  '--yolo',
  '--ignore-user-config',
  '--ignore-rules',
  '--safe-mode',
  '--pass-session-id',
  '--accept-hooks',
  '--checkpoints',
  '--no-restore-cwd',
  '--worktree',
  '-w',
  '--continue',
  '-c'
])

/** Reconcile explicit profile options only on a literal, direct Hermes invocation. */
export function reconcileHermesResumeProfile(
  command: string,
  profile: string,
  shell: AgentStartupShell
): string | null {
  const invocation = parseSafeAgentInvocation(command, shell, (tokens) =>
    findAgentExecutableIndex(tokens, shell, (token) => isAgentExecutableToken(token, ['hermes']))
  )
  if (!invocation || !HERMES_PROFILE_NAME.test(profile)) {
    return null
  }
  const { start, inner, head } = invocation
  const { tokens, spans } = invocation.parsed
  if (
    spans
      .slice(head)
      .some(
        (span) =>
          span.unquotedShellSyntax ||
          span.shellExpands ||
          (shell === 'powershell' && inner.slice(span.start, span.end) === '--%')
      )
  ) {
    return null
  }
  let result = ''
  let copiedThrough = 0
  for (let index = head + 1; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--' || token === '--args') {
      break
    }
    const joined = token.startsWith('--profile=')
    if (!joined && token !== '-p' && token !== '--profile') {
      continue
    }
    const previous = tokens[index - 1]
    // A bare option of unknown arity could own this token as its operand.
    if (previous.startsWith('-') && !previous.includes('=') && !HERMES_SWITCHES.has(previous)) {
      return null
    }
    const value = (joined ? token.slice('--profile='.length) : tokens[index + 1])
      ?.trim()
      .toLowerCase()
    if (!value || !HERMES_PROFILE_NAME.test(value)) {
      return null
    }
    const valueSpan = spans[index + (joined ? 0 : 1)]
    if (copiedThrough === 0) {
      const replacement =
        value === profile
          ? inner.slice(valueSpan.start, valueSpan.end)
          : joined
            ? `--profile=${profile}`
            : profile
      result = inner.slice(0, valueSpan.start) + replacement
    } else {
      result += inner.slice(copiedThrough, spans[index - 1].end)
    }
    copiedThrough = valueSpan.end
    index += joined ? 0 : 1
  }
  return copiedThrough === 0
    ? null
    : command.slice(0, start) +
        result +
        inner.slice(copiedThrough) +
        command.slice(start + inner.length)
}
