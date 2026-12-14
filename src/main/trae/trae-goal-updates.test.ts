import { describe, expect, it } from 'vitest'
import { traeThreadGoalReport } from './trae-goal-updates'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { TRAE_ACP_DIALECT } from './trae-acp-dialect'

describe('Trae goal identity', () => {
  it('keeps the provider creation time when a paused goal is restored', () => {
    const update = {
      sessionUpdate: 'session_info_update',
      _meta: {
        goal: {
          objective: 'Wait for the token',
          status: 'paused',
          tokenBudget: null,
          tokensUsed: 15890,
          timeUsedSeconds: 3,
          createdAt: 1796726744000
        }
      }
    }
    const translator = new AcpTimelineTranslator({
      sessionId: 'restored',
      dialect: TRAE_ACP_DIALECT
    })
    translator.beginLoad()
    const events = translator.notification(
      'session/update',
      { sessionId: 'restored', _meta: { isReplay: true }, update },
      1796726800000
    )
    expect(events).toMatchObject([
      {
        item: 'goal:1796726744000',
        body: {
          threadGoal: {
            state: 'set',
            goal: {
              objective: 'Wait for the token',
              status: 'paused',
              createdAt: 1796726744000,
              updatedAt: 1796726800000
            }
          }
        }
      }
    ])
    expect(
      translator.notification(
        'session/update',
        {
          sessionId: 'restored',
          _meta: { isReplay: true },
          update: { sessionUpdate: 'session_info_update', _meta: { goal: null } }
        },
        1796726801000
      )
    ).toMatchObject([{ body: { threadGoal: { state: 'cleared' } } }])
    translator.finishLoad()
    translator.dispose()
  })

  it('distinguishes an explicit clear from malformed or missing goal data', () => {
    expect(
      traeThreadGoalReport({ sessionUpdate: 'session_info_update', _meta: { goal: null } })
    ).toEqual({ goal: null })
    expect(
      traeThreadGoalReport({ sessionUpdate: 'session_info_update', _meta: {} })
    ).toBeUndefined()
    expect(
      traeThreadGoalReport({
        sessionUpdate: 'session_info_update',
        _meta: { goal: { objective: ' ', status: 'active', createdAt: -1 } }
      })
    ).toBeUndefined()
  })
})
