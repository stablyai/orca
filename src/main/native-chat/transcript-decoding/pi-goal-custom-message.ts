import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { extractString } from '../../../shared/text/trimmed-string'
import type { NativeChatBlock } from '../../../shared/native-chat/native-chat-types'

const PI_GOAL_PRESENTATION = 'pi-goal'
const PI_GOAL_OBJECTIVE_MAX_CHARS = 96

const PI_GOAL_STATUS_LABELS: Record<string, string> = {
  active: 'active',
  continuation: 'continuing',
  paused: 'paused',
  resumed: 'resumed',
  cleared: 'cleared',
  budget_limited: 'budget reached',
  complete: 'achieved'
}

/** pi-goal's continuation prompt is model-facing; the chat shows its lifecycle, not its content. */
export function piGoalEventBlock(record: Record<string, unknown>): NativeChatBlock | null {
  const details = asRecord(record.details)
  const goal = asRecord(details?.goal)
  if (
    !details ||
    !goal ||
    typeof goal.tokensUsed !== 'number' ||
    !Number.isFinite(goal.tokensUsed) ||
    typeof goal.timeUsedSeconds !== 'number' ||
    !Number.isFinite(goal.timeUsedSeconds)
  ) {
    return null
  }
  const kind = extractString(details.kind)
  // Inherited keys ('constructor', 'toString') must fall through to the continuation label.
  const status =
    kind && Object.hasOwn(PI_GOAL_STATUS_LABELS, kind)
      ? PI_GOAL_STATUS_LABELS[kind]
      : PI_GOAL_STATUS_LABELS.continuation
  const objective =
    typeof goal.objective === 'string' ? truncatePiGoalObjective(goal.objective) : ''
  const usage = piGoalUsage(goal.tokensUsed, goal.tokenBudget, goal.timeUsedSeconds)
  return {
    type: 'text',
    text: `pi-goal: ${status}${objective ? ` — ${objective}` : ''} (${usage})`,
    presentation: PI_GOAL_PRESENTATION
  }
}

function truncatePiGoalObjective(objective: string): string {
  const normalized = objective.replace(/\s+/g, ' ').trim()
  return normalized.length > PI_GOAL_OBJECTIVE_MAX_CHARS
    ? `${normalized.slice(0, PI_GOAL_OBJECTIVE_MAX_CHARS - 1)}…`
    : normalized
}

function piGoalUsage(tokensUsed: number, tokenBudget: unknown, timeUsedSeconds: number): string {
  if (typeof tokenBudget === 'number' && Number.isFinite(tokenBudget) && tokenBudget > 0) {
    return `${fmtPiGoalTokens(tokensUsed)} / ${fmtPiGoalTokens(tokenBudget)} tokens`
  }
  return fmtPiGoalElapsed(timeUsedSeconds)
}

function fmtPiGoalTokens(value: number): string {
  if (value >= 1_000_000) {
    return `${Math.round(value / 100_000) / 10}M`
  }
  if (value >= 1_000) {
    return `${Math.round(value / 100) / 10}K`
  }
  return String(value)
}

function fmtPiGoalElapsed(seconds: number): string {
  if (seconds < 60) {
    return `${seconds}s`
  }
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const rem = minutes % 60
  return rem ? `${hours}h ${rem}m` : `${hours}h`
}
