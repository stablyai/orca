import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { PlanEntry, SessionUpdate } from '../generated/acp-protocol.generated'
import {
  ACP_STANDARD_PLAN_ID,
  acpNamedPlanId
} from '../../../shared/native-chat/input/task-lists/native-chat-task-list-frames'

type StructuredPlanSpec = {
  planId: string
  bareId?: string
  steps: { title: string; status: PlanEntry['status'] }[]
}

const toSteps = (entries: readonly PlanEntry[]) =>
  entries.flatMap(({ content, status }) => (content.trim() ? [{ title: content, status }] : []))

function structuredPlanSpec(update: SessionUpdate): StructuredPlanSpec | null {
  if (update.sessionUpdate === 'plan') {
    return { planId: ACP_STANDARD_PLAN_ID, steps: toSteps(update.entries) }
  }
  const bareId =
    update.sessionUpdate === 'plan_update'
      ? update.plan.planId.trim()
      : update.sessionUpdate === 'plan_removed'
        ? update.planId.trim()
        : ''
  const planId = acpNamedPlanId(bareId)
  if (!planId) {
    return null
  }
  const steps =
    update.sessionUpdate === 'plan_update' && update.plan.type === 'items'
      ? toSteps(update.plan.entries)
      : []
  return { planId, bareId, steps }
}

export const hasStructuredPlanSteps = (update: SessionUpdate): boolean =>
  (structuredPlanSpec(update)?.steps.length ?? 0) > 0

/** Translate Antigravity ACP `plan`, `plan_update` and `plan_removed` into `update_steps` or tiny clear frames. */
export function translateStructuredAcpPlanUpdate(
  update: SessionUpdate,
  turn: string | undefined,
  join: ProviderTimelineJoin,
  planSnapshotKey: string | undefined
): ProviderTimelineEvent | null {
  const spec = structuredPlanSpec(update)
  if (!spec) {
    return null
  }
  if (spec.steps.length > 0) {
    return {
      type: 'item.update',
      item:
        planSnapshotKey ?? `acp-plan-snapshot:${JSON.stringify([turn ?? 'thread', spec.planId])}`,
      body: {
        kind: 'tool-call',
        name: 'update_steps',
        state: 'completed',
        input: { planId: spec.planId, steps: spec.steps }
      },
      join
    }
  }
  // Minimal clear frames stay tiny so oversized `_meta` or markdown content never truncates them.
  return {
    type: 'provider.frame',
    frameKind: spec.bareId === undefined ? 'plan' : 'plan_removed',
    payload:
      spec.bareId === undefined
        ? { sessionUpdate: 'plan', entries: [] }
        : { sessionUpdate: 'plan_removed', planId: spec.bareId },
    join
  }
}
