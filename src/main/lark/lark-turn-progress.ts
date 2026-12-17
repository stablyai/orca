// Live turn-activity step tracking, bounded hash deduplication, and answer work-summary resolution.
import type { ConnectorTurnActivityStep } from '../../shared/connectors/connector-turn-activity-contract'
import type { LarkCard2 } from './lark-cards'
import {
  LARK_MAX_EXACT_STEP_COUNT,
  LARK_STEP_TITLE_MAX_CHARS,
  clipCardChars,
  type LarkAnswerWorkSummary,
  type LarkCardStep
} from './lark-progress-cards'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import { updateOrRecallStatusCard, type ClaimedLarkStatusCard } from './lark-status-cards'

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

/** Resolves the folded work summary and footer text for a final answer card. */
export function resolveLarkAnswerPresentation(
  botName: string,
  fill: { outcome: string; tookMs?: number; filledAt: number },
  claimed?: {
    createdAt?: number
    steps?: readonly LarkCardStep[]
    stepCount?: number
    stepCountCapped?: boolean
  }
): { footerText: string; workSummary?: LarkAnswerWorkSummary } {
  const steps = fill.outcome === 'answered' && claimed?.steps?.length ? claimed.steps : undefined
  if (steps) {
    const derivedMs =
      claimed?.createdAt !== undefined && fill.filledAt > claimed.createdAt
        ? fill.filledAt - claimed.createdAt
        : undefined
    return {
      footerText: botName,
      workSummary: {
        steps,
        ...(claimed?.stepCount !== undefined ? { totalSteps: claimed.stepCount } : {}),
        ...(claimed?.stepCountCapped ? { totalStepsCapped: true } : {}),
        tookMs: fill.tookMs ?? derivedMs
      }
    }
  }
  const footerText =
    fill.outcome === 'answered' && fill.tookMs !== undefined
      ? `${botName} · Took ${Math.max(1, Math.round(fill.tookMs / 1_000))}s`
      : botName
  return { footerText }
}

/** Builds the status-card in-place updater for a claimed Lark turn slot. */
export function buildLarkStatusCardUpdater(
  client: LarkRestClient,
  stateStore: LarkStateStore,
  appId: string,
  answerDeliveryId: string,
  claimed: ClaimedLarkStatusCard | undefined
): ((card: LarkCard2) => Promise<boolean>) | undefined {
  if (!claimed) {
    return undefined
  }
  return claimed.alreadyPatched
    ? async () => {
        await stateStore.flush({ throwOnError: true })
        return true
      }
    : (card: LarkCard2) =>
        updateOrRecallStatusCard(client, stateStore, appId, claimed.messageId, card, {
          answerDeliveryId,
          releaseClaim: claimed.release
        })
}
