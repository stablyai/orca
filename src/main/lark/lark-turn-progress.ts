// Live turn-activity step tracking, bounded hash deduplication, and answer work-summary resolution.
import type { JournalConnectorReplyOutcome } from '../../shared/agent-session/journal/journal-connector-reply'
import { connectorReplyTurnOutcome } from '../../shared/agent-session/journal/journal-connector-reply-turn'
import type { ConnectorFailure } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorTurnActivityStep } from '../../shared/connectors/connector-turn-activity-contract'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import {
  localReplyText,
  localTurnReplyDeliveryId
} from '../external-conversations/local-connector-replies'
import {
  LARK_MAX_EXACT_STEP_COUNT,
  LARK_STEP_TITLE_MAX_CHARS,
  clipCardChars,
  type LarkCardStep
} from './lark-progress-cards'

export type LarkTurnActivityState = {
  activityPhases?: string[]
  seenActivityHashes?: Set<number>
  seenActivityCapped?: boolean
  currentActivity?: string
  planSteps?: ConnectorTurnActivityStep[]
  trailingPatchTimer?: ReturnType<typeof setTimeout>
}

const MAX_TRACKED_ACTIVITY_PHASES = 20

/** Fast 53-bit dual FNV-1a hash so turn-wide title dedupe stores one small number per step. */
function hashStepTitle(title: string): number {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < title.length; i += 1) {
    const c = title.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193)
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b)
  }
  return (h1 >>> 0) * 0x200000 + (h2 >>> 11)
}

/** Records a live activity event on a running turn, keeping the newest 20 phases and bounded hash identity. */
export function recordLarkTurnActivity(
  state: LarkTurnActivityState,
  event: { text?: string; steps?: readonly ConnectorTurnActivityStep[] }
): void {
  const text = event.text ? clipCardChars(event.text, LARK_STEP_TITLE_MAX_CHARS) : ''
  if (text) {
    state.currentActivity = text
    const phases = (state.activityPhases ??= [])
    const seen = (state.seenActivityHashes ??= new Set(phases.map(hashStepTitle)))
    const hash = hashStepTitle(text)
    if (!seen.has(hash)) {
      if (seen.size < LARK_MAX_EXACT_STEP_COUNT) {
        seen.add(hash)
      } else {
        state.seenActivityCapped = true
      }
    }
    const existingIdx = phases.indexOf(text)
    if (existingIdx !== -1) {
      if (existingIdx !== phases.length - 1) {
        phases.splice(existingIdx, 1)
        phases.push(text)
      }
    } else {
      phases.push(text)
      if (phases.length > MAX_TRACKED_ACTIVITY_PHASES) {
        phases.shift()
      }
    }
  }
  state.planSteps = event.steps?.length
    ? event.steps.slice(0, MAX_TRACKED_ACTIVITY_PHASES).map((step) => ({
        title: clipCardChars(step.title, LARK_STEP_TITLE_MAX_CHARS),
        status: step.status
      }))
    : undefined
}

/** Exact distinct step total up to LARK_MAX_EXACT_STEP_COUNT; saturates to capped N+ past the bound. */
export function describeLarkTurnStepCount(
  state: LarkTurnActivityState,
  steps: readonly LarkCardStep[]
): { totalSteps: number; capped: boolean } {
  const seen = state.seenActivityHashes
  if (!seen) {
    return { totalSteps: steps.length, capped: false }
  }
  if (state.seenActivityCapped) {
    return { totalSteps: LARK_MAX_EXACT_STEP_COUNT, capped: true }
  }
  let extra = 0
  for (const step of steps) {
    if (!seen.has(hashStepTitle(step.title))) {
      extra += 1
    }
  }
  const total = seen.size + extra
  return total > LARK_MAX_EXACT_STEP_COUNT
    ? { totalSteps: LARK_MAX_EXACT_STEP_COUNT, capped: true }
    : { totalSteps: total, capped: false }
}

export function countLarkTurnSteps(
  state: LarkTurnActivityState,
  steps: readonly LarkCardStep[]
): number {
  return describeLarkTurnStepCount(state, steps).totalSteps
}

/** Snapshot of completed steps and overflow count for pending-card storage or direct turn-end settlement. */
export function doneLarkTurnStepFields(state: LarkTurnActivityState): {
  steps?: LarkCardStep[]
  stepCount?: number
  stepCountCapped?: boolean
} {
  const steps = buildLarkTurnSteps(state, { done: true })
  if (steps.length === 0) {
    return {}
  }
  const { totalSteps, capped } = describeLarkTurnStepCount(state, steps)
  return {
    steps,
    ...(totalSteps > steps.length || capped ? { stepCount: totalSteps } : {}),
    ...(capped ? { stepCountCapped: true } : {})
  }
}

/** Builds a deduplicated step list combining observed activity phases and plan steps (plan status wins on overlap). */
export function buildLarkTurnSteps(
  state: LarkTurnActivityState,
  options: { done: boolean }
): LarkCardStep[] {
  const steps: LarkCardStep[] = []
  const byTitle = new Map<string, LarkCardStep>()
  const current = state.currentActivity
    ? clipCardChars(state.currentActivity, LARK_STEP_TITLE_MAX_CHARS)
    : ''
  const upsert = (raw: string, status: LarkCardStep['status'], overwrite: boolean) => {
    const title = clipCardChars(raw, LARK_STEP_TITLE_MAX_CHARS)
    if (!title) {
      return
    }
    const existing = byTitle.get(title)
    if (existing) {
      if (overwrite) {
        existing.status = status
      }
      return
    }
    const entry: LarkCardStep = { title, status }
    byTitle.set(title, entry)
    steps.push(entry)
  }
  for (const raw of state.activityPhases ?? []) {
    const title = clipCardChars(raw, LARK_STEP_TITLE_MAX_CHARS)
    upsert(title, options.done || title !== current ? 'completed' : 'in_progress', false)
  }
  for (const step of state.planSteps ?? []) {
    upsert(
      step.title,
      options.done ? (step.status === 'pending' ? 'pending' : 'completed') : step.status,
      true
    )
  }
  return steps
}

export function resolveLarkSettledStatusKind(outcome: string): 'done' | 'failed' {
  if (
    outcome === 'failed' ||
    outcome === 'interrupted' ||
    outcome === 'cleared' ||
    outcome === 'not_found'
  ) {
    return 'failed'
  }
  return 'done'
}

export function resolveLarkSettledTurnFields(
  fill: { tookMs?: number; filledAt: number },
  claimed?: {
    createdAt?: number
    steps?: readonly LarkCardStep[]
    stepCount?: number
    stepCountCapped?: boolean
  }
): {
  steps?: readonly LarkCardStep[]
  totalSteps?: number
  totalStepsCapped?: boolean
  tookMs?: number
} {
  const derivedMs =
    claimed?.createdAt !== undefined && fill.filledAt > claimed.createdAt
      ? fill.filledAt - claimed.createdAt
      : undefined
  const tookMs = fill.tookMs ?? derivedMs
  return {
    ...(claimed?.steps?.length ? { steps: claimed.steps } : {}),
    ...(claimed?.stepCount !== undefined ? { totalSteps: claimed.stepCount } : {}),
    ...(claimed?.stepCountCapped ? { totalStepsCapped: true } : {}),
    ...(tookMs !== undefined ? { tookMs } : {})
  }
}

/** Resolves the footer text for a new final answer card (omits duration when the folded card above shows it). */
export function resolveLarkAnswerFooter(
  botName: string,
  fill: { outcome: string; tookMs?: number },
  hasFoldedStatusCard: boolean
): string {
  return !hasFoldedStatusCard && fill.outcome === 'answered' && fill.tookMs !== undefined
    ? `${botName} · Took ${Math.max(1, Math.round(fill.tookMs / 1_000))}s`
    : botName
}

/** Maps a direct (no-journal) turn-ended event through the same outcome/copy helpers as the outbox path. */
export function buildDirectLarkTurnReply(
  event: Extract<ConversationEvent, { kind: 'turn-ended' }>,
  botName: string,
  startedAt?: number,
  nowMs = event.at
): {
  fill: {
    outcome: JournalConnectorReplyOutcome
    answerDeliveryId: string
    prose?: string
    failure?: ConnectorFailure
    tookMs?: number
    filledAt: number
  }
  markdown: string | null
} | null {
  if (event.stateOnly || event.origin !== 'delivery') {
    return null
  }
  const resolved = connectorReplyTurnOutcome({
    outcome: event.stopReason ?? 'success',
    prose: event.lastAssistantMessage?.trim() ?? '',
    bot: true
  })
  const tookMs = startedAt !== undefined ? Math.max(0, nowMs - startedAt) : undefined
  const fill = {
    outcome: resolved.outcome,
    answerDeliveryId: localTurnReplyDeliveryId(
      event.conversation.externalId,
      event.turnId,
      event.at,
      resolved.prose ?? resolved.outcome
    ),
    ...(resolved.prose ? { prose: resolved.prose } : {}),
    ...(event.failure && (resolved.outcome === 'failed' || resolved.outcome === 'interrupted')
      ? { failure: event.failure }
      : {}),
    ...(resolved.outcome === 'answered' && tookMs !== undefined ? { tookMs } : {}),
    filledAt: nowMs
  }
  // On the direct path the emitter already strips quiet/already-posted turns to empty prose.
  return {
    fill,
    markdown: resolved.outcome === 'no_answer' ? null : localReplyText(fill, botName)
  }
}

/** Builds the folded work summary of a finished turn from its persisted step fields. */
export function larkAnswerWorkSummary(
  steps: readonly LarkCardStep[] | undefined,
  stepCount: number | undefined,
  stepCountCapped: boolean | undefined,
  tookMs: number
): LarkAnswerWorkSummary | undefined {
  if (!steps) {
    return undefined
  }
  return {
    steps,
    ...(stepCount !== undefined ? { totalSteps: stepCount } : {}),
    ...(stepCountCapped ? { totalStepsCapped: true } : {}),
    tookMs
  }
}
