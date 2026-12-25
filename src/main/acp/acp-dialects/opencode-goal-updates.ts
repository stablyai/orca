// OpenCode 2.4.6+ reports each /goal change as `opencode/goal` metadata on `session_info_update`, null once cleared.

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AcpDialectNotification, AcpThreadGoalReport } from './acp-dialect'
import { isPlainRecord } from '../../../shared/validation/plain-record'

const GOAL_META = 'opencode/goal'

const goalSchema = lazyZodSchema(() =>
  z.looseObject({
    id: z.string().min(1),
    objective: z.string().trim().min(1),
    status: z.enum(['active', 'paused', 'complete'])
  })
)

function goalReport(value: unknown): AcpThreadGoalReport | undefined {
  if (value === null) {
    return { goal: null }
  }
  const goal = goalSchema.safeParse(value).data
  if (!goal) {
    return undefined
  }
  return {
    goal: {
      id: goal.id,
      objective: goal.objective,
      status: goal.status,
      tokenBudget: null,
      tokensUsed: 0,
      timeUsedSeconds: 0
    }
  }
}

/** Undefined for every other notification, so the update keeps its standard handling. */
export function openCodeGoalNotification(
  method: string,
  params: unknown
): AcpDialectNotification | undefined {
  // Plain checks first: this runs on every streamed update, and most carry no goal.
  if (
    method !== 'session/update' ||
    !isPlainRecord(params) ||
    !isPlainRecord(params.update) ||
    params.update.sessionUpdate !== 'session_info_update'
  ) {
    return undefined
  }
  const meta = params.update._meta
  const threadGoal =
    isPlainRecord(meta) && Object.hasOwn(meta, GOAL_META) ? goalReport(meta[GOAL_META]) : undefined
  if (!threadGoal) {
    return undefined
  }
  return { disposition: 'map', threadGoal }
}
