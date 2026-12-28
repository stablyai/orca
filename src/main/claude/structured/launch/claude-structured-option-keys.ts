import { AUTO_COMPACT_WINDOW_OPTION_ID } from '#shared/agent-session/options/auto-compact-window'

// Kept apart from claude-structured-options so the boot-time agent definition skips the session option writers.
const CLAUDE_STRUCTURED_OPTION_KEYS = new Set([
  'model',
  'effort',
  'fastMode',
  'interactionMode',
  AUTO_COMPACT_WINDOW_OPTION_ID
])

export function isClaudeStructuredOptionKey(key: string): boolean {
  return CLAUDE_STRUCTURED_OPTION_KEYS.has(key)
}
