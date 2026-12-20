import { describe, expect, it } from 'vitest'
import { OMP_ACP_DIALECT } from './omp-dialect'

const notify = (params: unknown) => OMP_ACP_DIALECT.notification?.('session/update', params, 0)

// `AcpGoalSnapshot` as can1357/oh-my-pi#23114 sends it.
const info = (meta: Record<string, unknown>, title?: string) => ({
  sessionId: 'ses_1',
  update: { sessionUpdate: 'session_info_update', ...(title ? { title } : {}), _meta: meta }
})
const goal = (status: string, tokenBudget: number | null = 50_000) => ({
  'omp/goal': {
    id: 'g1',
    objective: ' Ship the release ',
    status,
    tokenBudget,
    tokensUsed: 1200,
    timeUsedSeconds: 42
  }
})

const reported = (params: unknown) => {
  const mapped = notify(params)
  return mapped?.disposition === 'map' ? mapped.threadGoal : undefined
}

describe('omp goal notifications', () => {
  it('maps a goal with its budget and usage, and its clear', () => {
    expect(reported(info(goal('active')))).toEqual({
      goal: {
        id: 'g1',
        objective: 'Ship the release',
        status: 'active',
        tokenBudget: 50_000,
        tokensUsed: 1200,
        timeUsedSeconds: 42
      }
    })
    expect(reported(info({ 'omp/goal': null }))).toEqual({ goal: null })
  })

  it('maps budget-limited to the journal status and keeps an unbudgeted goal', () => {
    expect(reported(info(goal('budget-limited')))?.goal?.status).toBe('budgetLimited')
    expect(reported(info(goal('paused', null)))?.goal).toMatchObject({
      status: 'paused',
      tokenBudget: null
    })
  })

  it('leaves other session info, unknown statuses and pre-goal OMP builds to the standard handling', () => {
    expect(notify(info({}, 'Title'))).toBeUndefined()
    expect(notify(info(goal('dropped')))).toBeUndefined()
    expect(
      notify({ sessionId: 'ses_1', update: { sessionUpdate: 'session_info_update', title: 'T' } })
    ).toBeUndefined()
  })
})
