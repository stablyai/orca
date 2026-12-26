import { AGENT_CHILD_WORK_WORKFLOW_TEXT_MAX_LENGTH } from '#shared/agent-status/child-work/agent-status-child-work-workflow'
import { isCommandToolName } from '#shared/native-chat/tools/native-chat-tool-activity'

// `cd <dir> &&` and `NAME=value;` before the command a shell tool actually runs. Quoting or
// substitution it can't read plainly never matches, so that command stays as written.
// PowerShell reads curly quotes as quotes.
const QUOTED = /"(?:[^"“”„\\`$]|\\[^"“”„\\`$])*"|'[^'‘’‚‛]*'/.source
// A backslash before a name is a Windows separator; before anything else it may be an escape.
const BARE = /(?:[^\s;&|<>#"'“”„‘’‚‛`(){}$\\]|\\[\w.-])/.source
const SHELL_SETUP = new RegExp(
  `^(?:(?:cd\\s+(?:${QUOTED}|${BARE}+)|[A-Za-z_]\\w*=(?:${QUOTED}|${BARE}*))\\s*(?:&&|;)\\s*)+`
)
// Tools whose input is one file; a search tool's can be a pattern that only looks like a path.
const FILE_TOOL = /^(?:read|write|edit|multi_?edit|notebook_?edit)(?:_?file)?$/i
const POSIX_PATH = /^\//
// The agent's machine may run Windows whatever this one runs.
const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/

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
    return line.replace(SHELL_SETUP, '') || line
  }
  // A path cut at the host's limit (which then trims it) has lost its end, so it stays whole.
  if (
    !FILE_TOOL.test(toolName ?? '') ||
    line.length >= AGENT_CHILD_WORK_WORKFLOW_TEXT_MAX_LENGTH - 2
  ) {
    return line
  }
  return WINDOWS_PATH.test(line)
    ? pathEnd(line, /[\\/]/)
    : POSIX_PATH.test(line)
      ? pathEnd(line, /\//)
      : line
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
