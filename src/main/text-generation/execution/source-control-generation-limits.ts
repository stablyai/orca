import type { TextGenerationOperation } from '../source-control-text-generation-types'

export const SOURCE_CONTROL_GENERATION_TIMEOUT_MS = 60_000
const BACKGROUND_NAMING_TIMEOUT_MS = 180_000
const MEMBER_SELECTION_TIMEOUT_MS = 10_000
export const MAX_SOURCE_CONTROL_AGENT_OUTPUT_BYTES = 4 * 1024 * 1024

/** Nobody waits on naming, and Cursor can spend a minute on unreachable MCP servers before it reads the prompt. */
export function sourceControlGenerationTimeoutMs(
  operation: TextGenerationOperation,
  agentId: string
): number {
  if (operation === 'member-selection') {
    return MEMBER_SELECTION_TIMEOUT_MS
  }
  const naming = operation === 'branch-name' || operation === 'conversation-name'
  // Codex runs hold its home lock, which commit generation and usage reads wait on.
  return naming && agentId !== 'codex'
    ? BACKGROUND_NAMING_TIMEOUT_MS
    : SOURCE_CONTROL_GENERATION_TIMEOUT_MS
}
