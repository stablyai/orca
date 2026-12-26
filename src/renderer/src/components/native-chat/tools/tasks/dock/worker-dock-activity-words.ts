import { isCommandToolName } from '#shared/native-chat/tools/native-chat-tool-activity'

// `cd <dir> &&` and `NAME=value;` before the command a shell tool actually runs. Quoting or
// substitution it can't read plainly never matches, so that command stays as written.
const SHELL_SETUP =
  /^(?:(?:cd\s+(?:"[^"\\`$]*"|'[^']*'|[^\s;&|"'`()\\]+)|[A-Za-z_]\w*=(?:"[^"\\`$]*"|'[^']*'|[^\s;&|"'`()\\]*))\s*(?:&&|;)\s*)+/
const HOME = /(^|[\s"'=:(])(?:\/Users|\/home)\/[^/\s"'`;&|<>()]+(?=[/\s"'`;&|<>()]|$)/g
// Quoted names can have spaces; a row has no room to tell them from two words.
const POSIX_PATH = /^(?:~|\/)[^\s"']*$/
// The agent's machine may run Windows whatever this one runs.
const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)[^\s"']*$/

/** A path's last two names: a row has room for where it ends, not where it starts. */
function pathEnd(path: string, separator: RegExp): string {
  const names = path.split(separator).filter(Boolean)
  const joint = path.includes('\\') && separator.test('\\') ? '\\' : '/'
  return names.length > 3 ? `…${joint}${names.slice(-2).join(joint)}` : path
}

/** What a tool is given, as a one-line row can say it: a command without its setup, a file by the
 *  end of its path. Display only: the hover card and the transcript keep it whole. */
export function workerDockActivityInput(
  toolName: string | null | undefined,
  input: string
): string {
  const line = input.trim()
  if (isCommandToolName(toolName ?? '')) {
    // A command that is only setup stays as written.
    return (line.replace(SHELL_SETUP, '') || line).replace(HOME, '$1~')
  }
  if (WINDOWS_PATH.test(line)) {
    return pathEnd(line, /[\\/]/)
  }
  const short = line.replace(HOME, '$1~')
  return POSIX_PATH.test(short) ? pathEnd(short, /\//) : short
}

/** An agent's label without the phase it is listed under: `review:sidebar` under Review is `sidebar`. */
export function workerDockAgentLabel(label: string, phaseTitle: string): string {
  const phase = phaseTitle.trim()
  if (!phase || label.length <= phase.length + 1) {
    return label
  }
  const lead = label.slice(0, phase.length)
  const rest = label.slice(phase.length)
  return lead.toLowerCase() === phase.toLowerCase() && /^[:/]\s*\S/.test(rest)
    ? rest.slice(1).trim()
    : label
}
