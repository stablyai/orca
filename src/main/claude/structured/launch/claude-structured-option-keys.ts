// Kept apart from claude-structured-options so the boot-time agent definition skips the session option writers.
const CLAUDE_STRUCTURED_OPTION_KEYS = new Set([
  'model',
  'effort',
  'ultracode',
  'fastMode',
  'interactionMode'
])

export function isClaudeStructuredOptionKey(key: string): boolean {
  return CLAUDE_STRUCTURED_OPTION_KEYS.has(key)
}
