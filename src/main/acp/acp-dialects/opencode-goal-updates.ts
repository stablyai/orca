// OpenCode 2.4.6+ reports each /goal change as `opencode/goal` metadata on `session_info_update`, null once cleared.

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AcpDialectNotification, AcpThreadGoalReport } from './acp-dialect'
import { sessionInfoGoalNotification } from './acp-session-info-goal'

const goalSchema = lazyZodSchema(() =>
  z.looseObject({
    id: z.string().min(1),
    objective: z.string().trim().min(1),
    status: z.enum(['active', 'paused', 'complete'])
  })
)

function goalReport(value: unknown): AcpThreadGoalReport | undefined {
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
  return sessionInfoGoalNotification(method, params, 'opencode/goal', goalReport)
}
