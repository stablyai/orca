import { findClaudeExecutableIndex } from '../startup/agent-resume-launch-command'
import { tokenizeStartupCommand, type AgentStartupShell } from '../startup/tui-agent-startup-shell'

const BYPASS_FLAGS = new Set([
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions'
])
const MODE_FLAG = '--permission-mode'

function isPermissionToken(token: string): boolean {
  return BYPASS_FLAGS.has(token) || token === MODE_FLAG || token.startsWith(`${MODE_FLAG}=`)
}

// Also inside a larger word, such as a `sh -c '…'` script this cannot edit.
const PERMISSION_TEXT = /--(?:allow-)?dangerously-skip-permissions|--permission-mode/

/**
 * `command` without the permission flags of its `claude` invocation, splicing source spans so every
 * other byte keeps its quoting. Null when a permission flag cannot be removed with certainty: the
 * text does not tokenize as its shell reads it, or a flag sits outside Claude's own options.
 */
export function withoutClaudePermissionFlags(
  command: string,
  shell: AgentStartupShell
): string | null {
  const tokenized = tokenizeStartupCommand(command, shell)
  if (!tokenized.ok) {
    return null
  }
  const { tokens, spans } = tokenized
  if (!tokens.some((token) => PERMISSION_TEXT.test(token))) {
    return command
  }
  const claudeIndex = findClaudeExecutableIndex(tokens, shell)
  const terminator = tokens.indexOf('--', claudeIndex + 1)
  const optionsEnd = terminator === -1 ? tokens.length : terminator
  const cuts: { start: number; end: number }[] = []
  for (let i = 0; i < tokens.length; i += 1) {
    if (!PERMISSION_TEXT.test(tokens[i])) {
      continue
    }
    if (!isPermissionToken(tokens[i])) {
      return null
    }
    if (claudeIndex === -1 || i <= claudeIndex || i >= optionsEnd || spans[i].divergesFromShell) {
      return null
    }
    // A bare --permission-mode takes the next word as its mode.
    const end = tokens[i] === MODE_FLAG ? i + 1 : i
    if (end >= optionsEnd || spans[end].divergesFromShell) {
      return null
    }
    cuts.push({ start: spans[i - 1].end, end: spans[end].end })
    i = end
  }
  let result = command
  for (let i = cuts.length - 1; i >= 0; i -= 1) {
    result = `${result.slice(0, cuts[i].start)}${result.slice(cuts[i].end)}`
  }
  return result
}
