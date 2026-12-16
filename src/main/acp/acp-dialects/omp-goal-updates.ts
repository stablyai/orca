// OMP reports each /goal change as `omp/goal` metadata on `session_info_update`, null once cleared.

import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AgentJournalThreadGoalStatus } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import type { AcpDialectNotification, AcpThreadGoalReport } from './acp-dialect'

const GOAL_META = 'omp/goal'

const STATUS: Readonly<Record<string, AgentJournalThreadGoalStatus>> = {
  active: 'active',
  paused: 'paused',
  'budget-limited': 'budgetLimited',
  complete: 'complete'
}

const goalSchema = lazyZodSchema(() =>
  z.looseObject({
    id: z.string().min(1),
    objective: z.string().trim().min(1),
    status: z.string(),
    tokenBudget: z.number().int().nonnegative().nullish(),
    tokensUsed: z.number().int().nonnegative().optional(),
    timeUsedSeconds: z.number().int().nonnegative().optional()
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
  if (goal.status === 'dropped') {
    return { goal: null }
  }
  const status = Object.hasOwn(STATUS, goal.status) ? STATUS[goal.status] : undefined
  if (!status) {
    return undefined
  }
  return {
    goal: {
      id: goal.id,
      objective: goal.objective,
      status,
      tokenBudget: goal.tokenBudget ?? null,
      tokensUsed: goal.tokensUsed ?? 0,
      timeUsedSeconds: goal.timeUsedSeconds ?? 0
    }
  }
}

/** Undefined for every other notification, so the update keeps its standard handling. */
export function ompGoalNotification(
  method: string,
  params: unknown
): AcpDialectNotification | undefined {
  if (
    method !== 'session/update' ||
    !isRecord(params) ||
    !isRecord(params.update) ||
    params.update.sessionUpdate !== 'session_info_update'
  ) {
    return undefined
  }
  const meta = params.update._meta
  const threadGoal =
    isRecord(meta) && Object.hasOwn(meta, GOAL_META) ? goalReport(meta[GOAL_META]) : undefined
  if (!threadGoal) {
    return undefined
  }
  return { disposition: 'map', threadGoal }
}
