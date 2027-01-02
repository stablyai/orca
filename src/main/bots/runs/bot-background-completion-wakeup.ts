// Agents checked to start a later turn when background work they started finishes after the turn
// ends (Claude's task notifications; the ACP dialects declaring `reactiveWakeups`; Grok's own
// task-completed turn, recorded in acp/fixtures/s6-background.jsonl). Any other agent is unproven,
// so bot copy makes it no promise either way.
import type { BotAgent } from '#shared/bot-types'

const BACKGROUND_COMPLETION_STARTS_TURN: ReadonlySet<BotAgent> = new Set([
  'claude',
  'antigravity',
  'qwen-code',
  'codebuddy',
  'opencode',
  'opencode2',
  'kimi',
  'grok',
  'muse',
  'gajae-code'
])

export function botBackgroundCompletionStartsTurn(agent: BotAgent): boolean {
  return BACKGROUND_COMPLETION_STARTS_TURN.has(agent)
}
