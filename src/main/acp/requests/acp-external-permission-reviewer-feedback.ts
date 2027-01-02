// Autonomous denial notice formatting and follow-up feedback dispatch for external permission review.
import { randomUUID } from 'node:crypto'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import * as childState from '../session/children/acp-structured-child'
import { formatExternalPermissionReviewerAgentLabel } from './acp-external-permission-reviewer-runner'

const MAX_TOOL_LABEL_CHARS = 120

export type ExternalPermissionReviewerDenialEntry = {
  reviewerAgent: string
  toolCallId?: string
  toolLabel: string
  reason: string
  guidance?: string
}

type PendingDenialBatch = {
  entries: ExternalPermissionReviewerDenialEntry[]
  scheduled: boolean
  activityAtLastDenial: number
}

const pendingDenialsByChild = new WeakMap<childState.AcpStructuredChild, PendingDenialBatch>()

export function normalizeReviewerToolLabel(
  title: string | null | undefined,
  name: string | null | undefined
): string {
  const raw =
    (typeof title === 'string' && title.trim()) ||
    (typeof name === 'string' && name.trim()) ||
    'tool call'
  return sliceAtCodeUnitLimit(raw.replace(/\s+/gu, ' ').trim(), MAX_TOOL_LABEL_CHARS)
}

/** Concise visible transcript notice showing the user what the external reviewer blocked and advised. */
export function formatExternalPermissionReviewerDenialNotice(
  entry: ExternalPermissionReviewerDenialEntry
): string {
  const label = formatExternalPermissionReviewerAgentLabel(entry.reviewerAgent)
  const guidanceSuffix = entry.guidance ? ` — Guidance: ${entry.guidance}` : ''
  return `External reviewer (${label}) blocked "${entry.toolLabel}": ${entry.reason}${guidanceSuffix}`
}

/** Structured follow-up sent back to the ACP agent so it pivots instead of aborting silently. */
export function buildExternalPermissionReviewerDenialFollowUp(
  entries: readonly ExternalPermissionReviewerDenialEntry[]
): string {
  const firstAgent = entries[0]?.reviewerAgent ?? 'external reviewer'
  const label = formatExternalPermissionReviewerAgentLabel(firstAgent)
  const lines = entries.map((entry) => {
    const guidance = entry.guidance ? ` Guidance: ${entry.guidance}` : ''
    return `- "${entry.toolLabel}": ${entry.reason}.${guidance}`
  })
  return [
    `[External permission reviewer (${label}) blocked the following action(s) — NOT a manual user cancellation]`,
    ...lines,
    'Do not repeat or circumvent a blocked action. Decide how best to proceed: continue with a safer approach if possible, or let the user know what was blocked and why their explicit confirmation is needed.'
  ].join('\n')
}

/** Coalesces denied calls in the active turn and dispatches one automatic feedback continuation once the denied turn settles. */
export function scheduleAcpExternalReviewerDenialFollowUp(
  session: () => childState.AcpStructuredChild | null,
  expectedChild: childState.AcpStructuredChild,
  entry: ExternalPermissionReviewerDenialEntry
): void {
  const turns = expectedChild.turns
  if (!turns) {
    return
  }
  if (entry.toolCallId) {
    expectedChild.reviewContext?.markToolCallDenied(entry.toolCallId)
  }
  const activityNow = expectedChild.reviewContext?.activityGeneration ?? 0
  let batch = pendingDenialsByChild.get(expectedChild)
  if (!batch) {
    batch = { entries: [], scheduled: false, activityAtLastDenial: activityNow }
    pendingDenialsByChild.set(expectedChild, batch)
  }
  batch.entries.push(entry)
  batch.activityAtLastDenial = activityNow
  if (batch.scheduled) {
    return
  }
  batch.scheduled = true
  const withdrawalEpoch = turns.withdrawalEpoch
  // Wait for the denied prompt turn to finish settling (ACP agents often end the turn on reject_once).
  const settle = async (): Promise<void> => {
    // Yield one microtask so the synchronous permission reply finishes before checking idle state.
    await Promise.resolve()
    await turns.whenIdle(undefined, 'prompt')
    const currentBatch = pendingDenialsByChild.get(expectedChild)
    pendingDenialsByChild.delete(expectedChild)
    if (!currentBatch || currentBatch.entries.length === 0) {
      return
    }
    const current = session()
    if (
      current !== expectedChild ||
      !childState.isAcpReadySession(current) ||
      !current.turns ||
      current.turns.stopped ||
      current.turns.withdrawnSince(withdrawalEpoch) !== null ||
      current.turns.holdsSteers()
    ) {
      return
    }
    // Skip redundant follow-up if the agent already continued working or answered after the denial.
    const currentActivity = current.reviewContext?.activityGeneration ?? 0
    if (current.reviewContext && currentActivity > currentBatch.activityAtLastDenial) {
      return
    }
    const text = buildExternalPermissionReviewerDenialFollowUp(currentBatch.entries)
    current.turns.dispatch(
      {
        clientMessageId: `external-reviewer-feedback:${randomUUID()}`,
        prompt: [{ type: 'text', text }],
        requestedAt: Date.now(),
        adopted: true
      },
      'mail'
    )
  }
  void settle().catch(() => {
    pendingDenialsByChild.delete(expectedChild)
  })
}
