import { findClaudeExecutableIndex } from '../startup/agent-resume-launch-command'
import { tokenizeStartupCommand, type AgentStartupShell } from '../startup/tui-agent-startup-shell'
import {
  agentArgTerminatorIndex,
  agentRequiredValueOptions
} from '../../agent-session/options/launch/agent-session-option-agent-args'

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
  // A newline between words would run a second command, outside the one checked here.
  const gaps = spans.map((span, i) => line.slice(i === 0 ? 0 : spans[i - 1].end, span.start))
  gaps.push(line.slice(spans.at(-1)?.end ?? 0))
  if (gaps.some((gap) => !/^[ \t]*$/.test(gap))) {
    return null
  }
  const claudeIndex = findClaudeExecutableIndex(tokens, shell)
  if (claudeIndex === -1 || tokens.slice(0, claudeIndex + 1).some((t) => PERMISSION_TEXT.test(t))) {
    return null
  }
  // Words after `--` are Claude's prompt, never its options.
  const optionsEnd = agentArgTerminatorIndex('claude', tokens, claudeIndex + 1)
  const valueOptions = agentRequiredValueOptions('claude')
  // `$FLAGS`, `$(…)`, globs or braces can yield a permission flag only at runtime.
  const unchecked = (index: number): boolean =>
    index >= optionsEnd ||
    spans[index].shellExpands ||
    spans[index].divergesFromShell ||
    spans[index].unquotedShellSyntax === true
  const cuts: { start: number; end: number }[] = []
  for (let i = claudeIndex + 1; i < optionsEnd; i += 1) {
    const token = tokens[i]
    // A value option's own word is text, never a flag, so it is skipped with it.
    const takesNextWord = valueOptions.includes(token)
    if (unchecked(i) || (takesNextWord && unchecked(i + 1))) {
      return null
    }
    if (BYPASS_FLAGS.has(token) || token.startsWith(`${MODE_FLAG}=`)) {
      cuts.push({ start: spans[i - 1].end, end: spans[i].end })
    } else if (token === MODE_FLAG) {
      cuts.push({ start: spans[i - 1].end, end: spans[i + 1].end })
    } else if (
      !takesNextWord &&
      !valueOptions.some((option) => token.startsWith(`${option}=`)) &&
      PERMISSION_TEXT.test(token)
    ) {
      return null
    }
    i += takesNextWord ? 1 : 0
  }
  let result = line
  for (let i = cuts.length - 1; i >= 0; i -= 1) {
    result = `${result.slice(0, cuts[i].start)}${result.slice(cuts[i].end)}`
  }
  return result
}
