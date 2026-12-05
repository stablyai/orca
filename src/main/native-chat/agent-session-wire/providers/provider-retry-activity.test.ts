import { describe, expect, it } from 'vitest'
import type {
  AgentSessionSubscribeEvent,
  AgentSessionTurnActivity
} from '../../../../shared/agent-session/agent-session-wire'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession
} from '../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { createStructuredAgentSessionMessageProjection } from '../../../../shared/agent-session/view/structured-agent-session-message-stream'
import { selectStructuredAgentTurnActivity } from '../../../../shared/native-chat/transcript/turns/native-chat-turn-activity'
import { claudeApiRetryRowBody } from '../../../claude/structured/journal/claude-api-retry-row'
import { ClaudeOpenTurn } from '../../../claude/structured/turns/claude-open-turn'
import { createClaudeTurnActivityPublisher } from '../../../claude/structured/turns/claude-turn-activity'
import { codexProviderRetryRowBody } from '../../../codex/structured/journal/codex-provider-retry-row'
import type { StructuredAgentSessionEventSink } from '../journal-ingress/structured-agent-session-event-sink'
import {
  claudeProviderFrameActivity,
  createCodexProviderActivityReader
} from './provider-frame-activity'

const BASE_TIME = 1_700_000_000_000

function createRecordingSink(): {
  sink: StructuredAgentSessionEventSink
  activities: (AgentSessionTurnActivity | null)[]
} {
  const activities: (AgentSessionTurnActivity | null)[] = []
  const sink: StructuredAgentSessionEventSink = {
    appendItem: () => true,
    appendTombstone: () => true,
    publish: () => {},
    setActivity: (activity) => {
      activities.push(activity)
    }
  }
  return { sink, activities }
}

describe('provider retry activity mapping and clearing', () => {
  it('maps Codex 429, 5xx, and dropped-connection retries and clears on next non-retry frame', () => {
    const read = createCodexProviderActivityReader()

    const rateLimit = read(
      'error',
      {
        error: {
          message: 'Reconnecting... 2/5',
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } },
          additionalDetails: 'exceeded retry limit, last status: 429 Too Many Requests',
          misalignment: null
        },
        willRetry: true,
        threadId: 'thread-1',
        turnId: 'turn-1'
      },
      BASE_TIME
    )
    expect(rateLimit).toEqual({
      text: 'Rate limited · retrying (2/5)',
      retry: {
        kind: 'rate_limited',
        attempt: 2,
        maxAttempts: 5,
        rawMessage: 'exceeded retry limit, last status: 429 Too Many Requests'
      }
    })

    const serverBusy = read(
      'error',
      {
        error: {
          message: 'Reconnecting... 2/5',
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 503 } },
          additionalDetails: 'unexpected status 503 Service Unavailable: no healthy upstream',
          misalignment: null
        },
        willRetry: true,
        threadId: 'thread-1',
        turnId: 'turn-1'
      },
      BASE_TIME + 1_000
    )
    expect(serverBusy).toEqual({
      text: 'Server busy · retrying (2/5)',
      retry: {
        kind: 'server_error',
        attempt: 2,
        maxAttempts: 5,
        rawMessage: 'unexpected status 503 Service Unavailable: no healthy upstream'
      }
    })

    const droppedWithoutAttempts = read(
      'error',
      {
        error: {
          message: 'Reconnecting... waiting for network',
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } },
          additionalDetails: 'stream disconnected before completion: Transport error',
          misalignment: null
        },
        willRetry: true,
        threadId: 'thread-1',
        turnId: 'turn-1'
      },
      BASE_TIME + 2_000
    )
    expect(droppedWithoutAttempts).toEqual({
      text: 'Server busy · retrying',
      retry: {
        kind: 'server_error',
        rawMessage: 'stream disconnected before completion: Transport error'
      }
    })

    // Non-retry item streaming delta clears the retry even without a fresh item/started.
    expect(
      read('item/agentMessage/delta', { itemId: 'item-1', delta: 'Fixed.' }, BASE_TIME + 3_000)
    ).toBeNull()
    // Subsequent deltas keep normal behavior (undefined) once retry is cleared.
    expect(
      read('item/agentMessage/delta', { itemId: 'item-1', delta: ' Done.' }, BASE_TIME + 3_100)
    ).toBeUndefined()

    // Terminal error (willRetry: false) clears retry activity immediately.
    expect(
      read(
        'error',
        {
          error: {
            message: 'Reconnecting... 5/5',
            codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } },
            additionalDetails: null
          },
          willRetry: true
        },
        BASE_TIME + 4_000
      )
    ).toEqual({
      text: 'Rate limited · retrying (5/5)',
      retry: {
        kind: 'rate_limited',
        attempt: 5,
        maxAttempts: 5,
        rawMessage: '429 Too Many Requests'
      }
    })
    expect(
      read('error', { error: { message: 'Failed' }, willRetry: false }, BASE_TIME + 5_000)
    ).toBeNull()
  })

  it('maps Claude 429 with delay and clears once on the next root non-retry event', () => {
    const update = claudeProviderFrameActivity(
      'message:system:api_retry',
      {
        type: 'system',
        subtype: 'api_retry',
        attempt: 1,
        max_retries: 10,
        retry_delay_ms: 12_000,
        error_status: 429,
        error: 'rate_limit',
        session_id: 'claude-session-1',
        uuid: 'retry-uuid-1'
      },
      BASE_TIME
    )
    expect(update).toEqual({
      text: 'Rate limited · retrying in 12s (1/10)',
      retry: {
        kind: 'rate_limited',
        attempt: 1,
        maxAttempts: 10,
        retryAt: BASE_TIME + 12_000,
        rawMessage: '429 Too Many Requests'
      }
    })

    const { sink, activities } = createRecordingSink()
    const turn = new ClaudeOpenTurn({
      sink,
      turnSuperseded: () => {},
      endOpenWork: () => {}
    })
    turn.open(
      {
        sessionId: 'claude-session-1',
        turnId: 'turn-claude-1',
        startedAt: BASE_TIME,
        userItemId: 'user-1'
      },
      BASE_TIME
    )
    activities.length = 0
    const publisher = createClaudeTurnActivityPublisher(turn, sink)

    publisher.publish({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME,
      message: {
        type: 'system',
        subtype: 'api_retry',
        attempt: 1,
        max_retries: 10,
        retry_delay_ms: 12_000,
        error_status: 429,
        error: 'rate_limit',
        session_id: 'claude-session-1',
        uuid: 'retry-uuid-1'
      }
    })
    // Subagent frame must not clear the root turn's retry activity.
    publisher.publish({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME + 500,
      message: {
        type: 'stream_event',
        parent_tool_use_id: 'tool-subagent-1',
        event: { type: 'content_block_delta' }
      }
    })
    // Root stream_event clears the retry once; subsequent deltas emit no extra setActivity(null).
    publisher.publish({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME + 12_000,
      message: {
        type: 'stream_event',
        event: { type: 'message_start' }
      }
    })
    publisher.publish({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME + 12_050,
      message: {
        type: 'stream_event',
        event: { type: 'content_block_delta' }
      }
    })

    expect(activities).toEqual([
      {
        turnId: 'turn-claude-1',
        text: 'Rate limited · retrying in 12s (1/10)',
        retry: {
          kind: 'rate_limited',
          attempt: 1,
          maxAttempts: 10,
          retryAt: BASE_TIME + 12_000,
          rawMessage: '429 Too Many Requests'
        }
      },
      null
    ])
  })

  it('admits retryAt updates in the session reducer and corrects remote host clock skew', () => {
    const turnId = 'turn-remote-1'
    const first = claudeProviderFrameActivity(
      'message:system:api_retry',
      {
        type: 'system',
        subtype: 'api_retry',
        attempt: 1,
        max_retries: 10,
        retry_delay_ms: 12_000,
        error_status: 429,
        error: 'rate_limit'
      },
      BASE_TIME + 60_000
    )
    const second = claudeProviderFrameActivity(
      'message:system:api_retry',
      {
        type: 'system',
        subtype: 'api_retry',
        attempt: 1,
        max_retries: 10,
        retry_delay_ms: 12_000,
        error_status: 429,
        error: 'rate_limit'
      },
      BASE_TIME + 65_000
    )
    expect(first && first.retry).toBeTruthy()
    expect(second && second.retry).toBeTruthy()

    const snapshot: AgentSessionSubscribeEvent = {
      type: 'snapshot',
      sessionId: 's1',
      fence: 1,
      hostNow: BASE_TIME + 60_000,
      activity: { turnId, text: first!.text, retry: first!.retry },
      page: {
        sessionId: 's1',
        epoch: 'e1',
        direction: 'tail',
        items: [],
        removedItemIds: [],
        submissions: [],
        window: { oldest: null, newest: null, nextCursor: { epoch: 'e1', sequence: 1 } },
        liveCursor: { epoch: 'e1', sequence: 1 },
        hasOlder: false,
        hasNewer: false,
        hostNow: BASE_TIME + 60_000
      }
    }
    const state1 = reduceStructuredAgentSession(
      EMPTY_STRUCTURED_AGENT_SESSION,
      { type: 'event', event: snapshot },
      BASE_TIME
    )
    const selected1 = selectStructuredAgentTurnActivity(
      state1.items,
      turnId,
      state1.activity,
      state1.hostClock
    )
    // Host clock is 60s ahead of client clock; local retryAt lands at BASE_TIME + 12_000.
    expect(selected1?.retry?.retryAt).toBe(BASE_TIME + 12_000)

    // Same text/attempt/turnId with a new retryAt must not be dropped as a no-op batch.
    const batch: AgentSessionSubscribeEvent = {
      type: 'batch',
      sessionId: 's1',
      fence: 1,
      hostNow: BASE_TIME + 65_000,
      activity: { turnId, text: second!.text, retry: second!.retry },
      batch: {
        cursor: { epoch: 'e1', sequence: 1 },
        items: [],
        removedItemIds: [],
        submissions: []
      }
    }
    const state2 = reduceStructuredAgentSession(
      state1,
      { type: 'event', event: batch },
      BASE_TIME + 5_000
    )
    expect(state2).not.toBe(state1)
    expect(state2.activity?.retry?.retryAt).toBe(BASE_TIME + 77_000)
    const selected2 = selectStructuredAgentTurnActivity(
      state2.items,
      turnId,
      state2.activity,
      state2.hostClock
    )
    expect(selected2?.retry?.retryAt).toBe(BASE_TIME + 17_000)
  })

  it('omits persisted Claude and Codex providerRetrying rows from projected transcripts while keeping terminal failures', () => {
    const project = createStructuredAgentSessionMessageProjection()
    const items: AgentJournalRenderItem[] = [
      {
        itemId: 'user-1',
        sequence: 1,
        revision: 1,
        observedAt: BASE_TIME,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Fix backoff.' }] }
      },
      {
        itemId: 'claude-retry',
        sequence: 2,
        revision: 1,
        observedAt: BASE_TIME + 500,
        body: claudeApiRetryRowBody({
          type: 'system',
          subtype: 'api_retry',
          attempt: 1,
          max_retries: 10,
          retry_delay_ms: 12_000,
          error_status: 429,
          error: 'rate_limit'
        })
      },
      {
        itemId: 'codex-retry',
        sequence: 3,
        revision: 1,
        observedAt: BASE_TIME + 1_000,
        body: codexProviderRetryRowBody({
          error: {
            message: 'Reconnecting... 2/5',
            codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } },
            additionalDetails: '429 Too Many Requests'
          },
          willRetry: true
        })
      },
      {
        itemId: 'terminal-failure',
        sequence: 4,
        revision: 1,
        observedAt: BASE_TIME + 2_000,
        body: {
          kind: 'status',
          tone: 'error',
          ...agentSessionFailureWords(agentSessionFailureFact('providerUnavailable'), {
            provider: 'codex',
            agentName: 'Codex',
            surface: 'row'
          })
        }
      }
    ]
    const projected = project(items, [], [])
    expect(projected.map((row) => row.id)).toEqual(['user-1', 'terminal-failure'])
  })
})
