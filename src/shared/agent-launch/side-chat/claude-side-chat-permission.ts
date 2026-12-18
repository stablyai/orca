import type { CommandTokenSpan } from '../../source-control/ai/generation/commit-message-prompt'
import {
  agentArgTerminatorIndex,
  agentRequiredValueOptions
} from '../../agent-session/options/launch/agent-session-option-agent-args'
import { findClaudeExecutableIndex } from '../startup/agent-resume-launch-command'
import { tokenizeStartupCommand, type AgentStartupShell } from '../startup/tui-agent-startup-shell'

const BYPASS_FLAGS = new Set([
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions'
])
const MODE_FLAG = '--permission-mode'
// Also inside a larger word, such as a `sh -c '…'` script.
const PERMISSION_TEXT = /--(?:allow-)?dangerously-skip-permissions|--permission-mode/

type ClaudeLine = {
  tokens: string[]
  spans: CommandTokenSpan[]
  claudeIndex: number
  /** Claude's `--`, or the end; words after it are its prompt, never its options. */
  optionsEnd: number
}

/** One `claude` command whose options can be read; null for anything else, such as a newline that would run a second command or PowerShell's `--%`. */
function readClaudeLine(line: string, shell: AgentStartupShell): ClaudeLine | null {
  const tokenized = tokenizeStartupCommand(line, shell)
  if (!tokenized.ok) {
    return null
  }
  const { tokens, spans } = tokenized
  const gaps = spans.map((span, i) => line.slice(i === 0 ? 0 : spans[i - 1].end, span.start))
  gaps.push(line.slice(spans.at(-1)?.end ?? 0))
  const claudeIndex = findClaudeExecutableIndex(tokens, shell)
  if (
    gaps.some((gap) => !/^[ \t]*$/.test(gap)) ||
    // PowerShell's stop-parsing token passes every later quote literally; a side chat never needs it.
    spans.some((span) => line.slice(span.start, span.end) === '--%') ||
    claudeIndex === -1 ||
    tokens.slice(0, claudeIndex + 1).some((token) => PERMISSION_TEXT.test(token))
  ) {
    return null
  }
  return {
    tokens,
    spans,
    claudeIndex,
    optionsEnd: agentArgTerminatorIndex('claude', tokens, claudeIndex + 1)
  }
}

/** Claude's option words, each with its value word when it takes one; a value is text, never a flag. */
function* claudeOptions(line: ClaudeLine): Generator<{ index: number; value?: number }> {
  const valueOptions = agentRequiredValueOptions('claude')
  for (let i = line.claudeIndex + 1; i < line.optionsEnd; i += 1) {
    const token = line.tokens[i]
    const takesValue =
      valueOptions.includes(token) ||
      (token === '--resume' && line.tokens[i + 1]?.startsWith('-') === false)
    yield takesValue ? { index: i, value: i + 1 } : { index: i }
    i += takesValue ? 1 : 0
  }
}

/** `line` without the permission flags of its `claude`, spliced so every other byte keeps its quoting. */
export function withoutClaudePermissionFlags(line: string, shell: AgentStartupShell): string {
  const read = readClaudeLine(line, shell)
  if (!read) {
    // Left whole: the side chat's launch check refuses what it cannot read.
    return line
  }
  const { tokens, spans } = read
  let result = line
  const options = [...claudeOptions(read)].toReversed()
  for (const { index, value } of options) {
    const token = tokens[index]
    const end =
      token === MODE_FLAG && value !== undefined && value < tokens.length
        ? spans[value].end
        : BYPASS_FLAGS.has(token) || token.startsWith(`${MODE_FLAG}=`)
          ? spans[index].end
          : null
    if (end !== null) {
      result = `${result.slice(0, spans[index - 1].end)}${result.slice(end)}`
    }
  }
  return result
}

/**
 * Whether the command a side chat will run forks the parent as built: one `claude` whose own
 * options carry the fork's resume, session id and settings (the transcript stays off), and, under a
 * restricted parent, its live `--permission-mode` and no other permission flag. Anything the shell
 * could reshape at runtime among those options fails it.
 */
export function isClaudeSideChatLaunchIntact(
  command: string,
  shell: AgentStartupShell,
  fork: { parentId: string; sideSessionId: string; settings: string; permissionMode?: string }
): boolean {
  const read = readClaudeLine(command, shell)
  if (!read) {
    return false
  }
  const { tokens, spans, optionsEnd } = read
  const expected: Record<string, string | null> = {
    '--resume': fork.parentId,
    '--fork-session': null,
    '--session-id': fork.sideSessionId,
    '--settings': fork.settings,
    ...(fork.permissionMode ? { [MODE_FLAG]: fork.permissionMode } : {})
  }
  const unchecked = (index: number): boolean =>
    index >= optionsEnd ||
    spans[index].shellExpands ||
    spans[index].divergesFromShell ||
    spans[index].unquotedShellSyntax === true
  const found = new Set<string>()
  for (const { index, value } of claudeOptions(read)) {
    const token = tokens[index]
    const valueText = value === undefined ? null : tokens[value]
    // The fork's own words are quoted by the launch builder, so their text is what Claude reads.
    const ours = Object.hasOwn(expected, token) && expected[token] === valueText
    if (ours) {
      found.add(token)
      continue
    }
    if (unchecked(index) || (value !== undefined && unchecked(value))) {
      return false
    }
    if (fork.permissionMode && value === undefined && PERMISSION_TEXT.test(token)) {
      return false
    }
    if (fork.permissionMode && token === MODE_FLAG) {
      return false
    }
  }
  return Object.keys(expected).every((flag) => found.has(flag))
}
