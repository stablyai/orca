import type { SessionOptionValue } from '../../native-chat/input/native-chat-session-options'
import type { TuiAgent } from '../catalog/tui-agent'
import {
  CODEX_PROFILE_HOME_BINDING_ENV,
  CODEX_PROFILE_HOME_BINDING_OPTION_ID,
  CODEX_PROFILE_SESSION_OPTION_ID,
  codexProfilesInArgs,
  isCodexExecutable,
  isCodexProfileName
} from './codex-profile'
import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'

/** Carry a picker binding only on the fresh launch, where terminal preflight consumes it. */
export function codexProfileHomeBindingEnv(args: {
  agent: TuiAgent
  sessionOptions?: Record<string, SessionOptionValue>
}): Record<string, string> | undefined {
  const binding = args.sessionOptions?.[CODEX_PROFILE_HOME_BINDING_OPTION_ID]
  return args.agent === 'codex' &&
    args.sessionOptions?.[CODEX_PROFILE_SESSION_OPTION_ID] &&
    typeof binding === 'string'
    ? { [CODEX_PROFILE_HOME_BINDING_ENV]: binding }
    : undefined
}

// Why on the head: a Codex thread keeps its provider, and resume, fork and restart replay the head.
export function withCodexProfile(
  args: {
    agent: TuiAgent
    sessionOptions?: Record<string, SessionOptionValue>
    shell: AgentStartupShell
  },
  command: string,
  agentArgs: readonly string[]
): { ok: true; command: string } | { ok: false; error: string } {
  const profile =
    args.agent === 'codex' ? args.sessionOptions?.[CODEX_PROFILE_SESSION_OPTION_ID] : undefined
  if (profile === undefined || profile === '') {
    return { ok: true, command }
  }
  if (typeof profile !== 'string' || !isCodexProfileName(profile)) {
    return { ok: false, error: 'The Codex profile name is invalid.' }
  }
  const executable = args.shell === 'powershell' ? command.replace(/^\s*&\s*/, '') : command
  const head = tokenizeStartupCommand(executable, args.shell)
  const headTokens = head.ok ? head.tokens.slice(1) : []
  // The agent args follow the head in one argv, so a `--` in the head also ends their options.
  const named = codexProfilesInArgs([...headTokens, ...agentArgs])
  if (named.some((name) => name !== profile)) {
    return {
      ok: false,
      error: `The Codex command or its arguments already name another profile. Remove it to start with the profile "${profile}".`
    }
  }
  if (named.length > 1) {
    return {
      ok: false,
      error: `The Codex command and its arguments name the profile "${profile}" more than once, and Codex accepts one profile flag. Remove the extra flags.`
    }
  }
  const plainCommandRequired = {
    ok: false,
    error: 'A Codex profile needs a plain Codex command. Remove the command override in Settings.'
  } as const
  // A wrapper or compound line could hand the flag to another program, even one already named,
  // and a shell comment would drop the appended flag.
  if (
    !head.ok ||
    head.spans.some((span) => span.divergesFromShell) ||
    !isCodexExecutable(head.tokens[0]) ||
    /[;&|<>`$()\n]|(?:^|\s)#/.test(executable)
  ) {
    return plainCommandRequired
  }
  if (named.length > 0) {
    return { ok: true, command }
  }
  // After `--` Codex reads a prompt, so an appended profile would not select one.
  if (headTokens.includes('--')) {
    return plainCommandRequired
  }
  return {
    ok: true,
    command: `${command} ${quoteStartupArg('--profile', args.shell)} ${quoteStartupArg(profile, args.shell)}`
  }
}
