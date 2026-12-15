import { describe, expect, it } from 'vitest'
import { agentSessionGoalCheckDisplay } from '../../../shared/agent-session/thread-goals/agent-session-goal-check-display'
import { agentSessionThreadGoalStartsTurns } from '../../../shared/agent-session/thread-goals/agent-session-thread-goal'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { OPENCODE_ACP_DIALECT } from './opencode-dialect'

const notify = (params: unknown) => OPENCODE_ACP_DIALECT.notification?.('session/update', params, 0)

// Shapes recorded from opencode 2.5.0 over ACP.
const info = (meta: Record<string, unknown>, title?: string) => ({
  sessionId: 'ses_1',
  update: { sessionUpdate: 'session_info_update', ...(title ? { title } : {}), _meta: meta }
})
const goal = (status: string) => ({
  'opencode/goal': {
    id: 'g1',
    objective: ' Create three files ',
    status,
    rounds: 0,
    maxRounds: 50,
    boot: 'b1',
    updatedAt: 1
  }
})

const reported = (params: unknown) => {
  const mapped = notify(params)
  return mapped?.disposition === 'map' ? mapped.threadGoal : undefined
}

describe('opencode goal notifications', () => {
  it('maps a goal and its clear', () => {
    expect(reported(info(goal('complete')))).toEqual({
      goal: {
        id: 'g1',
        objective: 'Create three files',
        status: 'complete',
        tokenBudget: null,
        tokensUsed: 0,
        timeUsedSeconds: 0
      }
    })
    expect(reported(info({ 'opencode/goal': null }))).toEqual({ goal: null })
  })

  it('leaves other session info and unknown statuses to the standard handling', () => {
    expect(notify(info({}, 'Title'))).toBeUndefined()
    expect(notify(info(goal('archived')))).toBeUndefined()
  })

  it('leaves updates from opencode builds without goal metadata unchanged', () => {
    expect(
      notify({ sessionId: 'ses_1', update: { sessionUpdate: 'session_info_update', title: 'T' } })
    ).toBeUndefined()
    expect(
      notify({
        sessionId: 'ses_1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } }
      })
    ).toBeUndefined()
  })

  it('keeps an active goal working without another ACP prompt', () => {
    const lane = new AcpTimelineTranslator({
      sessionId: 'ses_1',
      dialect: OPENCODE_ACP_DIALECT
    })
    const goalBody = (status: string) => {
      const events = lane.notification('session/update', info(goal(status)), 1)
      return events.flatMap((event) =>
        event.type === 'item.update' && event.body.kind === 'status' ? [event.body] : []
      )
    }

    const active = goalBody('active')[0]
    expect(active?.threadGoal).toMatchObject({
      state: 'set',
      goal: { status: 'active' },
      continues: true,
      continuedAt: 1
    })
    expect(
      active && agentSessionGoalCheckDisplay(null, [{ sequence: 1, body: active }])
    ).toMatchObject({ status: 'active', continues: true, continuedAt: 1 })
    expect(active && agentSessionThreadGoalStartsTurns({ sequence: 1, body: active })).toBe(true)

    const complete = goalBody('complete')[0]
    expect(complete?.threadGoal).toMatchObject({
      state: 'set',
      goal: { status: 'complete' }
    })
    expect(complete?.threadGoal).not.toHaveProperty('continues')
    expect(complete?.threadGoal).not.toHaveProperty('continuedAt')
    expect(
      complete && agentSessionGoalCheckDisplay(null, [{ sequence: 2, body: complete }])
    ).not.toHaveProperty('continues')
    expect(complete && agentSessionThreadGoalStartsTurns({ sequence: 2, body: complete })).toBe(
      false
    )
  })

  it('only marks goals as provider-continued on dialects that declare it', () => {
    const lane = new AcpTimelineTranslator({
      sessionId: 'ses_1',
      dialect: { ...OPENCODE_ACP_DIALECT, goalContinues: undefined }
    })
    const events = lane.notification('session/update', info(goal('active')), 1)
    const row = events.find((event) => event.type === 'item.update')
    const body = row?.type === 'item.update' && row.body.kind === 'status' ? row.body : undefined
    expect(body).toMatchObject({
      threadGoal: { state: 'set', goal: { status: 'active' } }
    })
    expect(body?.threadGoal).not.toHaveProperty('continues')
    expect(body?.threadGoal).not.toHaveProperty('continuedAt')
  })

  it('omits the continuation anchor when the report time is unknown', () => {
    const lane = new AcpTimelineTranslator({
      sessionId: 'ses_1',
      dialect: OPENCODE_ACP_DIALECT
    })
    const events = lane.notification('session/update', info(goal('active')), 0)
    const row = events.find((event) => event.type === 'item.update')
    const body = row?.type === 'item.update' && row.body.kind === 'status' ? row.body : undefined
    expect(body?.threadGoal).toMatchObject({
      state: 'set',
      goal: { status: 'active' },
      continues: true
    })
    expect(body?.threadGoal).not.toHaveProperty('continuedAt')
  })

  it('starts a fresh host anchor when an active goal resumes', () => {
    const lane = new AcpTimelineTranslator({
      sessionId: 'ses_1',
      dialect: OPENCODE_ACP_DIALECT
    })
    const goalBody = (status: 'active' | 'paused', at: number) =>
      lane
        .notification('session/update', info(goal(status)), at)
        .flatMap((event) =>
          event.type === 'item.update' && event.body.kind === 'status'
            ? [event.body.threadGoal]
            : []
        )[0]

    expect(goalBody('active', 10)).toMatchObject({ continues: true, continuedAt: 10 })
    expect(goalBody('paused', 20)).not.toHaveProperty('continues')
    expect(goalBody('active', 30)).toMatchObject({ continues: true, continuedAt: 30 })
  })
})
