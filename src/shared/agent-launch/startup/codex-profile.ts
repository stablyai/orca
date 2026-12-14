import type { SessionOptionValue } from '../../native-chat/input/native-chat-session-options'
import type { TuiAgent } from '../catalog/tui-agent'
import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'

/** The launch choice that names a Codex config profile (`codex --profile <name>`). */
export const CODEX_PROFILE_SESSION_OPTION_ID = 'profile'

const CODEX_PROFILE_FILE_SUFFIX = '.config.toml'
const CODEX_PROFILE_FLAGS = ['-p', '--profile']

/** Names come from file names and land in argv and paths, so only plain names pass. */
export function isCodexProfileName(name: string): boolean {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) && !name.includes('..') && !name.endsWith('.')
  )
}

/** The profile a `<name>.config.toml` file in a Codex home defines, or null for any other file. */
export function codexProfileNameFromFileName(fileName: string): string | null {
  if (!fileName.endsWith(CODEX_PROFILE_FILE_SUFFIX)) {
    return null
  }
  const name = fileName.slice(0, -CODEX_PROFILE_FILE_SUFFIX.length)
  return isCodexProfileName(name) ? name : null
}

export function codexProfileFileName(name: string): string {
  return `${name}${CODEX_PROFILE_FILE_SUFFIX}`
}

/** The profile argv tokens already name, or undefined when they name none. */
export function codexProfileInArgs(tokens: readonly string[]): string | undefined {
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--') {
      return undefined
    }
    if (CODEX_PROFILE_FLAGS.includes(token)) {
      return tokens[index + 1]
    }
    const joined = CODEX_PROFILE_FLAGS.find((flag) => token.startsWith(`${flag}=`))
    if (joined) {
      return token.slice(joined.length + 1)
    }
  }
  return undefined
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
  const head = tokenizeStartupCommand(command, args.shell)
  const named = codexProfileInArgs([...(head.ok ? head.tokens.slice(1) : []), ...agentArgs])
  if (named !== undefined) {
    return named === profile
      ? { ok: true, command }
      : {
          ok: false,
          error: `The Codex command or its arguments already name another profile. Remove it to start with the profile "${profile}".`
        }
  }
  // A wrapper or compound line could hand the flag to another program.
  if (!head.ok || /[;&|<>`$()\n]/.test(command)) {
    return {
      ok: false,
      error: 'A Codex profile needs a plain Codex command. Remove the command override in Settings.'
    }
  }
  return {
    ok: true,
    command: `${command} ${quoteStartupArg('--profile', args.shell)} ${quoteStartupArg(profile, args.shell)}`
  }
}
