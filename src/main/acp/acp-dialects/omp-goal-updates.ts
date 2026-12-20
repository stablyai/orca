// OMP reports goal mode as `omp/goal` metadata on `session_info_update` (`AcpGoalSnapshot`, can1357/oh-my-pi#23114); null means no goal.

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AcpDialectNotification, AcpThreadGoalReport } from './acp-dialect'
import { sessionInfoGoalNotification } from './acp-session-info-goal'

const STATUS = {
  active: 'active',
  paused: 'paused',
  'budget-limited': 'budgetLimited',
  complete: 'complete'
} as const

const count = () => z.number().finite().nonnegative()

const goalSchema = lazyZodSchema(() =>
  z.looseObject({
    id: z.string().min(1),
    objective: z.string().trim().min(1),
    status: z.enum(['active', 'paused', 'budget-limited', 'complete']),
    tokenBudget: count().nullable(),
    tokensUsed: count(),
    timeUsedSeconds: count()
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
      status: STATUS[goal.status],
      tokenBudget: goal.tokenBudget,
      tokensUsed: goal.tokensUsed,
      timeUsedSeconds: goal.timeUsedSeconds
    }
  }
}

/** Undefined for every other notification, so the update keeps its standard handling. */
export function ompGoalNotification(
  method: string,
  params: unknown
): AcpDialectNotification | undefined {
  return sessionInfoGoalNotification(method, params, 'omp/goal', goalReport)
}
