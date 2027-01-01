import { isAgentExecutableToken } from './agent-executable-args'
import { HERMES_PROFILE_NAME } from './hermes-profile'
import { tokenizeStartupCommand, type AgentStartupShell } from './tui-agent-startup-shell'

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
  const parsed = tokenizeStartupCommand(command, shell)
  if (!parsed.ok || !HERMES_PROFILE_NAME.test(profile)) {
    return null
  }
  const { tokens, spans } = parsed
  const head =
    shell === 'powershell' && command.slice(spans[0]?.start, spans[0]?.end) === '&' ? 1 : 0
  if (
    !isAgentExecutableToken(tokens[head] ?? '', ['hermes']) ||
    !/^[ \t]*$/.test(command.slice(spans.at(-1)?.end ?? 0)) ||
    spans.some((span, index) => {
      const gap = command.slice(spans[index - 1]?.end ?? 0, span.start)
      return (
        !/^[ \t]*$/.test(gap) ||
        (index >= head &&
          (span.divergesFromShell ||
            span.unquotedShellSyntax ||
            span.shellExpands ||
            (shell === 'powershell' && command.slice(span.start, span.end) === '--%')))
      )
    })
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
          ? command.slice(valueSpan.start, valueSpan.end)
          : joined
            ? `--profile=${profile}`
            : profile
      result = command.slice(0, valueSpan.start) + replacement
    } else {
      result += command.slice(copiedThrough, spans[index - 1].end)
    }
    copiedThrough = valueSpan.end
    index += joined ? 0 : 1
  }
  return copiedThrough === 0 ? null : result + command.slice(copiedThrough)
}
