import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND } from '../../../shared/agent-session/failures/agent-session-failure'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { HERMES_ACP_DIALECT } from '../acp-dialects/hermes-dialect'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'

const SESSION = 'session-1'
const update = (value: unknown) => ({ sessionId: SESSION, update: value })
const reply = (text: string) =>
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })

describe('ACP compaction provider failure preservation', () => {
  it('preserves signed-out failure evidence reported mid-turn during Hermes /compact', () => {
    const lane = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: HERMES_ACP_DIALECT,
      agentName: 'Hermes'
    })
    lane.openPrompt('compact-1', 4, 'compact:1')
    const absorbed = lane.notification(
      'session/update',
      reply('Hermes is not connected to any AI provider yet. Run hermes model to configure one.'),
      5
    )
    expect(absorbed).toEqual([])

    const events = lane.promptResult('compact-1', { stopReason: 'error' }, 6)
    expect(events).toEqual([
      expect.objectContaining({
        type: 'item.update',
        item: 'turn-failure:compact:1',
        body: expect.objectContaining({
          kind: 'status',
          tone: 'error',
          failure: expect.objectContaining({ kind: 'notSignedIn' })
        })
      }),
      { type: 'turn.end', at: 6, state: 'completed', outcome: 'failure' }
    ])
  })

  it('surfaces Antigravity quota-limit notices during /compact on end_turn', () => {
    const observedAt = 1_700_000_000_000
    const lane = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    lane.openPrompt('compact-1', observedAt - 10, 'compact:1')
    const absorbed = lane.notification(
      'session/update',
      reply(
        '\n\u26a0 Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h30m0s.\n'
      ),
      observedAt
    )
    expect(absorbed).toEqual([])

    const events = lane.promptResult('compact-1', { stopReason: 'end_turn' }, observedAt + 10)
    expect(events).toEqual([
      expect.objectContaining({
        type: 'item.update',
        item: 'turn-failure:compact:1',
        body: expect.objectContaining({
          kind: 'status',
          tone: 'warning',
          failure: expect.objectContaining({
            kind: 'usageLimitReached',
            usageLimit: { resetsAt: observedAt + (2 * 60 + 30) * 60_000 }
          })
        })
      }),
      { type: 'turn.end', at: observedAt + 10, state: 'completed', outcome: 'failure' }
    ])
  })

  it('preserves Antigravity 403 prediction denial during /compact on end_turn', () => {
    const lane = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    lane.openPrompt('compact-1', 4, 'compact:1')
    const notice =
      '\n\u26a0 agent executor error: Error 403, Message: Permission aiplatform.endpoints.predict denied, Status: PERMISSION_DENIED, Details: []\n'
    expect(lane.notification('session/update', reply(notice), 5)).toEqual([])

    const events = lane.promptResult('compact-1', { stopReason: 'end_turn' }, 6)
    expect(events).toEqual([
      expect.objectContaining({
        type: 'item.update',
        item: 'turn-failure:compact:1',
        body: expect.objectContaining({
          kind: 'status',
          tone: 'error',
          providerFrame: expect.objectContaining({
            kind: ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND
          })
        })
      }),
      { type: 'turn.end', at: 6, state: 'completed', outcome: 'failure' }
    ])
  })

  it('keeps non-provider compaction_update failures on compactionFailed', () => {
    const lane = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: GENERIC_ACP_DIALECT,
      agentName: 'Agent'
    })
    lane.openPrompt('compact-1', 4, 'compact:1')
    expect(
      lane.notification(
        'session/update',
        update({
          sessionUpdate: 'compaction_update',
          compactionId: 'cmp-1',
          status: 'failed',
          error: 'Could not summarize history'
        }),
        5
      )
    ).toEqual([])

    const events = lane.promptResult('compact-1', { stopReason: 'end_turn' }, 6)
    expect(events).toEqual([
      expect.objectContaining({
        type: 'item.close',
        item: 'compaction:compact:1',
        body: expect.objectContaining({
          kind: 'status',
          tone: 'error',
          failure: expect.objectContaining({ kind: 'compactionFailed' })
        })
      }),
      { type: 'turn.end', at: 6, state: 'completed', outcome: 'failure' }
    ])
  })
})
