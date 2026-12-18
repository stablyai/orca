import { findClaudeExecutableIndex } from '../startup/agent-resume-launch-command'
import { tokenizeStartupCommand, type AgentStartupShell } from '../startup/tui-agent-startup-shell'

const BYPASS_FLAGS = new Set([
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions'
])
const MODE_FLAG = '--permission-mode'
// Also inside a larger word, such as a `sh -c '…'` script this cannot edit.
const PERMISSION_TEXT = /--(?:allow-)?dangerously-skip-permissions|--permission-mode/

/**
 * `line` with no permission flags of its own on the `claude` it runs, so the explicit
 * `--permission-mode` the side chat adds is the only one; source spans are spliced so every other
 * byte keeps its quoting. Null when the line cannot be checked: it does not tokenize as its shell
 * reads it, names no `claude`, expands anything into Claude's options, or carries a flag elsewhere.
 */
export function withOnlyClaudePermissionMode(
  line: string,
  shell: AgentStartupShell
): string | null {
  const tokenized = tokenizeStartupCommand(line, shell)
  if (!tokenized.ok) {
    return null
  }
  const { tokens, spans } = tokenized
  const claudeIndex = findClaudeExecutableIndex(tokens, shell)
  if (claudeIndex === -1 || tokens.slice(0, claudeIndex + 1).some((t) => PERMISSION_TEXT.test(t))) {
    return null
  }
  // Words after `--` are Claude's prompt, never its options.
  const terminator = tokens.indexOf('--', claudeIndex + 1)
  const optionsEnd = terminator === -1 ? tokens.length : terminator
  const cuts: { start: number; end: number }[] = []
  for (let i = claudeIndex + 1; i < optionsEnd; i += 1) {
    const span = spans[i]
    // `$FLAGS`, `$(…)`, globs or braces can yield a permission flag only at runtime.
    if (span.shellExpands || span.divergesFromShell || span.unquotedShellSyntax) {
      return null
    }
    const token = tokens[i]
    if (BYPASS_FLAGS.has(token) || token.startsWith(`${MODE_FLAG}=`)) {
      cuts.push({ start: spans[i - 1].end, end: span.end })
    } else if (token === MODE_FLAG) {
      const value = spans[i + 1]
      if (
        i + 1 >= optionsEnd ||
        value.shellExpands ||
        value.divergesFromShell ||
        value.unquotedShellSyntax
      ) {
        return null
      }
      cuts.push({ start: spans[i - 1].end, end: value.end })
      i += 1
    } else if (PERMISSION_TEXT.test(token)) {
      return null
    }
  }
  let result = line
  for (let i = cuts.length - 1; i >= 0; i -= 1) {
    result = `${result.slice(0, cuts[i].start)}${result.slice(cuts[i].end)}`
  }
  return result
}
