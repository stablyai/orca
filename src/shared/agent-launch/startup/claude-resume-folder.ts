import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../agent-accounts/claude/claude-profile-routing'
import { findAgentExecutableIndex } from './agent-executable-args'
import {
  isPosixStartupShell,
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'

/** Where one Claude resume runs instead of the pane's selected account. */
export type ClaudeResumeFolder =
  | { kind: 'config-dir'; configDir: string }
  | { kind: 'system-default' }

const CLAUDE_CONFIG_DIR_ENV = 'CLAUDE_CONFIG_DIR'
const CLAUDE_RESUME_FOLDER_ENV = [CLAUDE_CONFIG_DIR_ENV, CLAUDE_PROFILE_POINTER_ENV]
// A pointer file naming no account, which the `claude` function runs as System default.
const SYSTEM_DEFAULT_WORD = `${CLAUDE_PROFILE_POINTER_ENV}=/dev/null`

// Shells, by name, known to run `NAME=value command` with the assignment on that command alone.
const PER_COMMAND_ASSIGNMENT_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish'])

/**
 * Assignments on the `claude` invocation alone, so its shell keeps following the selection after
 * it exits. The `claude` shell function runs a CLAUDE_CONFIG_DIR that is not Orca's own as that
 * launch's folder, and a pointer naming no account as System default (restoring the user's own
 * folder). Any other shell (csh, PowerShell, cmd, an unknown one) resumes on the selection.
 */
export function claudeResumeFolderPrefix(
  folder: ClaudeResumeFolder | undefined,
  shell: AgentStartupShell,
  typedLineShell: string | undefined
): string {
  if (
    !folder ||
    !isPosixStartupShell(shell) ||
    !typedLineShell ||
    !PER_COMMAND_ASSIGNMENT_SHELLS.has(typedLineShell)
  ) {
    return ''
  }
  return folder.kind === 'config-dir'
    ? `${CLAUDE_CONFIG_DIR_ENV}=${quoteStartupArg(folder.configDir, shell)} `
    : `${SYSTEM_DEFAULT_WORD} `
}

export const isClaudeLaunchWord = (word: string): boolean =>
  word === 'claude' || word.endsWith('/claude')

/** A word claudeResumeFolderPrefix puts before `claude`: the tokenizer expands no `~` or `$VAR`,
 *  so a user's own relative folder is left to the shell. */
function isClaudeResumeFolderWord(word: string): boolean {
  return (
    word === SYSTEM_DEFAULT_WORD ||
    new RegExp(`^${CLAUDE_CONFIG_DIR_ENV}=(?:/|[A-Za-z]:[\\\\/])`).test(word)
  )
}

/** `command`'s `claude` behind the claudeResumeFolderPrefix words right before it: those words,
 *  the token index they start at, and where they and `claude` start in `command`. */
export function claudeResumeFolderLaunch(
  command: string,
  shell: AgentStartupShell
): { words: string[]; firstWordIndex: number; wordsStart: number; claudeStart: number } | null {
  if (
    !isPosixStartupShell(shell) ||
    !CLAUDE_RESUME_FOLDER_ENV.some((name) => command.includes(`${name}=`))
  ) {
    return null
  }
  const parsed = tokenizeStartupCommand(command, shell)
  if (!parsed.ok) {
    return null
  }
  const index = findAgentExecutableIndex(parsed.tokens, shell, isClaudeLaunchWord)
  let start = index
  while (
    start > 0 &&
    isClaudeResumeFolderWord(parsed.tokens[start - 1]) &&
    !parsed.spans[start - 1].divergesFromShell &&
    !parsed.spans[start - 1].unquotedShellSyntax
  ) {
    start -= 1
  }
  return start < index
    ? {
        words: parsed.tokens.slice(start, index),
        firstWordIndex: start,
        wordsStart: parsed.spans[start].start,
        claudeStart: parsed.spans[index].start
      }
    : null
}

/** `env` as the `claude` shell function hands it to Claude for `command`'s resume folder words. */
export function withClaudeResumeFolderEnv(
  env: Record<string, string>,
  command: string,
  shell: AgentStartupShell
): Record<string, string> {
  const words = claudeResumeFolderLaunch(command, shell)?.words
  if (!words) {
    return env
  }
  const launched = { ...env }
  for (const word of words) {
    const at = word.indexOf('=')
    launched[word.slice(0, at)] = word.slice(at + 1)
  }
  if (words.includes(SYSTEM_DEFAULT_WORD)) {
    // System default runs in the user's own folder, else Claude's default one.
    const own = launched[CLAUDE_USER_CONFIG_DIR_ENV]
    delete launched[CLAUDE_INJECTED_CONFIG_DIR_ENV]
    if (own && launched[CLAUDE_CONFIG_DIR_ENV]) {
      launched[CLAUDE_CONFIG_DIR_ENV] = own
    } else {
      delete launched[CLAUDE_CONFIG_DIR_ENV]
    }
  }
  return launched
}
