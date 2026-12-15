import type { SessionOptionValue } from '../../native-chat/input/native-chat-session-options'
import type { TuiAgent } from '../catalog/tui-agent'
import type { CommandTokenSpan } from '../../source-control/ai/generation/commit-message-prompt'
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

/** Why both the terminal and chat paths refuse: Codex would run on its default provider. */
export function codexProfileMissingMessage(profile: string, file: string): string {
  return `Codex profile "${profile}" was not found: ${file} is not a file. Orca did not start Codex, because Codex would run on its default provider instead. Add the profile file to that Codex home, or start the tab without the profile.`
}

export function codexProfileInvalidMessage(profile: string): string {
  return `Codex profile "${profile}" is not a valid profile name. Orca did not start Codex.`
}

export function codexProfileFileName(name: string): string {
  return `${name}${CODEX_PROFILE_FILE_SUFFIX}`
}

/** Every profile argv tokens name, in order, up to the first `--`. */
export function codexProfilesInArgs(tokens: readonly string[]): string[] {
  const profiles: string[] = []
  for (let index = 0; index < tokens.length && tokens[index] !== '--'; index += 1) {
    const token = tokens[index]
    const joined = CODEX_PROFILE_FLAGS.find((flag) => token.startsWith(`${flag}=`))
    if (CODEX_PROFILE_FLAGS.includes(token)) {
      profiles.push(tokens[index + 1] ?? '')
      index += 1
    } else if (joined) {
      profiles.push(token.slice(joined.length + 1))
    } else if (/^-p[^-]/.test(token)) {
      // Codex also reads `-plocal` as `-p local`.
      profiles.push(token.slice(2))
    }
  }
  return profiles
}

export function isCodexExecutable(token: string | undefined): boolean {
  const basename = token?.split(/[\\/]/).pop()?.toLowerCase()
  return basename !== undefined && /^codex(?:\.(?:exe|cmd|bat|ps1))?$/.test(basename)
}

/** The arguments of each Codex command in a tokenized line. Another program's words, such as
 *  `nix-shell -p codex`, are not Codex's, so they never name a profile. */
export function codexCommandArgs(line: {
  tokens: readonly string[]
  spans: readonly CommandTokenSpan[]
}): string[][] {
  const commands: string[][] = []
  let start = 0
  for (let end = 0; end <= line.tokens.length; end += 1) {
    // An unquoted `;`, `&` or `|` ends a command; so does PowerShell's call operator `&`.
    const separator = line.spans[end]?.divergesFromShell && /[;&|]/.test(line.tokens[end])
    if (end < line.tokens.length && !separator) {
      continue
    }
    let head = start
    while (head < end && /^[A-Za-z_]\w*=/.test(line.tokens[head])) {
      head += 1
    }
    if (head < end && isCodexExecutable(line.tokens[head])) {
      commands.push(line.tokens.slice(head + 1, end))
    }
    start = end + 1
  }
  return commands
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
  const headTokens = head.ok ? head.tokens.slice(1) : []
  // Each source ends its own options at `--`, so scan them apart.
  const named = [...codexProfilesInArgs(headTokens), ...codexProfilesInArgs(agentArgs)]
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
  // A wrapper or compound line could hand the flag to another program, even one already named.
  if (!head.ok || !isCodexExecutable(head.tokens[0]) || /[;&|<>`$()\n]/.test(command)) {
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
