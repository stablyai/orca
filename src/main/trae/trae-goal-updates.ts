import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { AcpDialect, AcpThreadGoalReport } from '../acp/acp-dialects/acp-dialect'

const goalUpdate = lazyZodSchema(() =>
  z.object({
    sessionUpdate: z.literal('session_info_update'),
    _meta: z.object({
      goal: z
        .object({
          objective: z.string().trim().min(1),
          status: z.enum(['active', 'paused', 'blocked', 'budgetLimited', 'complete']),
          tokenBudget: z.number().int().nonnegative().nullable(),
          tokensUsed: z.number().int().nonnegative(),
          timeUsedSeconds: z.number().int().nonnegative(),
          createdAt: z.number().int().positive()
        })
        .nullable()
    })
  })
)

export function traeThreadGoalReport(update: unknown): AcpThreadGoalReport | undefined {
  const parsed = goalUpdate.safeParse(update)
  if (!parsed.success) {
    return undefined
  }
  const goal = parsed.data._meta.goal
  return { goal: goal === null ? null : { ...goal, id: String(goal.createdAt) } }
}

export const TRAE_GOAL_CONTROL: NonNullable<AcpDialect['threadGoalControl']> = {
  supported: ({ _meta }) => {
    const goal = _meta?.goal
    if (typeof goal !== 'object' || goal === null) {
      return false
    }
    const actions = 'actions' in goal ? goal.actions : undefined
    return (
      'controlMethod' in goal &&
      goal.controlMethod === '_session/goal' &&
      Array.isArray(actions) &&
      ['set', 'pause', 'resume', 'clear'].every((action) => actions.includes(action))
    )
  },
  requests: (change, replacesGoal) => {
    const clear = { method: '_session/goal', params: { action: 'clear' } }
    if (change.kind === 'clear') {
      return [clear]
    }
    if (change.kind === 'status') {
      return [
        {
          method: '_session/goal',
          params: { action: change.status === 'active' ? 'resume' : 'pause' }
        }
      ]
    }
    return [
      ...(replacesGoal ? [clear] : []),
      { method: '_session/goal', params: { action: 'set', objective: change.objective } }
    ]
  }
}
