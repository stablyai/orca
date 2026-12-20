import { describe, expect, it } from 'vitest'
import type {
  AgentSessionSubscribeEvent,
  AgentSessionTurnActivity
} from '../../../../shared/agent-session/agent-session-wire'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession
} from '../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { createStructuredAgentSessionMessageProjection } from '../../../../shared/agent-session/view/structured-agent-session-message-stream'
import { selectStructuredAgentTurnActivity } from '../../../../shared/native-chat/transcript/turns/native-chat-turn-activity'
import { isAdmissibleAgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-schemas'
import {
  CLAUDE_API_RETRY_FRAME_KIND,
  claudeApiRetryRowBody
} from '../../../claude/structured/journal/claude-api-retry-row'
import { createClaudeJournalTranslator } from '../../../claude/structured/journal/claude-structured-journal-translation'
import { createClaudeProviderFrameFallback } from '../../../claude/structured/launch/claude-structured-provider-fallback'
import { ClaudeOpenTurn } from '../../../claude/structured/turns/claude-open-turn'
import { createClaudeTurnActivityPublisher } from '../../../claude/structured/turns/claude-turn-activity'
import { codexProviderRetryRowBody } from '../../../codex/structured/journal/codex-provider-retry-row'
import { createCodexJournalTranslator } from '../../../codex/structured/journal/codex-structured-journal-translation'
import type { StructuredAgentSessionEventSink } from '../journal-ingress/structured-agent-session-event-sink'
import {
  claudeProviderFrameActivity,
  codexProviderFrameActivity,
  createCodexProviderActivityReader
} from './provider-frame-activity'

const BASE_TIME = 1_700_000_000_000

function createRecordingSink(): {
  sink: StructuredAgentSessionEventSink
  activities: (AgentSessionTurnActivity | null)[]
  written: AgentJournalItemBody[]
} {
  const activities: (AgentSessionTurnActivity | null)[] = []
  const written: AgentJournalItemBody[] = []
  const sink: StructuredAgentSessionEventSink = {
    appendItem: (_id, body) => {
      written.push(body)
      return true
    },
    appendTombstone: () => true,
    publish: () => {},
    setActivity: (activity) => {
      activities.push(activity)
    }
  }
  return { sink, activities, written }
}

const CODEX_CAPACITY_DETAILS = 'Selected model is at capacity. Please try a different model.'
const CODEX_STREAM_DROP = 'stream disconnected before completion:'

function codexRetryOf(
  additionalDetails: string,
  codexErrorInfo: unknown = { responseStreamDisconnected: { httpStatusCode: null } }
) {
  return codexProviderFrameActivity('error', {
    error: { message: 'Reconnecting... 1/5', codexErrorInfo, additionalDetails },
    willRetry: true
  })?.retry
}

function claudeRetryOf(error: string) {
  return claudeProviderFrameActivity('message:system:api_retry', {
    type: 'system',
    subtype: 'api_retry',
    attempt: 1,
    max_retries: 10,
    retry_delay_ms: 1_000,
    error_status: null,
    error
  })?.retry
}

describe('provider retry activity mapping and clearing', () => {
  it.each([
    [
      'Codex ServerOverloaded wrapped as a stream disconnect',
      codexRetryOf(CODEX_CAPACITY_DETAILS),
      { kind: 'server_error' }
    ],
    [
      'Codex InternalServerError wrapped as a stream disconnect',
      codexRetryOf('We’re currently experiencing high demand, which may cause temporary errors.'),
      { kind: 'server_error' }
    ],
    [
      'Codex 0.136-0.153 InternalServerError with a straight apostrophe',
      codexRetryOf("We're currently experiencing high demand, which may cause temporary errors."),
      { kind: 'server_error' }
    ],
    [
      'Codex PolicyCapacityUnavailable wrapped as a stream disconnect',
      codexRetryOf('Policy-restricted capacity is unavailable. Please try again later.'),
      { kind: 'server_error' }
    ],
    [
      'Codex bare serverOverloaded',
      codexRetryOf(CODEX_CAPACITY_DETAILS, 'serverOverloaded'),
      { kind: 'server_error' }
    ],
    [
      'Codex Connection failed',
      codexRetryOf(
        'Connection failed: error sending request for url (https://api.openai.com/v1/responses)'
      ),
      { kind: 'connection_error' }
    ],
    [
      'Codex response.failed server_error wrapped as a stream disconnect',
      codexRetryOf(
        `${CODEX_STREAM_DROP} An error occurred while processing your request. You can retry your request, or contact us through our help center at help.openai.com if the error persists.`
      ),
      { kind: 'temporary_error' }
    ],
    [
      'Codex server-sent websocket close',
      codexRetryOf(`${CODEX_STREAM_DROP} websocket closed by server before response.completed`),
      { kind: 'temporary_error' }
    ],
    [
      'Codex HTTP 502',
      codexRetryOf('unexpected status 502 Bad Gateway: upstream connect error', {
        responseStreamDisconnected: { httpStatusCode: 502 }
      }),
      { kind: 'temporary_error', httpStatus: 502 }
    ],
    ['Claude no-status unknown', claudeRetryOf('unknown'), { kind: 'connection_error' }],
    ['Claude no-status server_error', claudeRetryOf('server_error'), { kind: 'connection_error' }],
    ['Claude no-status overloaded', claudeRetryOf('overloaded'), { kind: 'server_error' }],
    ['Claude no-status rate_limit', claudeRetryOf('rate_limit'), { kind: 'rate_limited' }]
  ])('classifies %s and keeps status only for temporary errors', (_label, retry, expected) => {
    expect({ kind: retry?.kind, httpStatus: retry?.httpStatus }).toEqual(expected)
  })

  it.each([
    'stream closed before response.completed',
    'idle timeout waiting for SSE',
    'idle timeout waiting for websocket',
    'idle timeout sending websocket request',
    'websocket closed',
    'IO error: Connection reset by peer (os error 54)',
    'Transport error: network error: error decoding response body'
  ])('classifies the Codex transport drop "%s" as a connection error', (drop) => {
    expect(codexRetryOf(`${CODEX_STREAM_DROP} ${drop}`)?.kind).toBe('connection_error')
  })

  it('maps Codex 429, 5xx, and stream-disconnect retries, parses only Reconnecting n/m, and clears on next non-retry frame', () => {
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

    const transportWithoutAttempts = read(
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
    expect(transportWithoutAttempts).toEqual({
      text: 'Temporary error · retrying',
      retry: {
        kind: 'temporary_error',
        rawMessage: 'stream disconnected before completion: Transport error'
      }
    })

    // Arbitrary n/m ratios in prose (dates, quotas, paths) must not be misread as attempts.
    const arbitraryRatio = read(
      'error',
      {
        error: {
          message: 'Rate limit 10/100 requests on 2026/12/05',
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } },
          additionalDetails: '429 Too Many Requests'
        },
        willRetry: true
      },
      BASE_TIME + 2_500
    )
    expect(arbitraryRatio).toEqual({
      text: 'Rate limited · retrying',
      retry: {
        kind: 'rate_limited',
        rawMessage: '429 Too Many Requests'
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

  it('maps Claude 429 with countdown-free fallback text, clears retry on stream/assistant frames, and preserves compaction', () => {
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
      text: 'Rate limited · retrying (1/10)',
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

    // Compaction activity must not be cleared by root stream or assistant frames.
    publisher.publish({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME,
      message: { type: 'system', subtype: 'status', status: 'compacting' }
    })
    publisher.publish({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME + 100,
      message: { type: 'stream_event', event: { type: 'content_block_delta' } }
    })
    publisher.publish({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME + 200,
      message: { type: 'assistant', message: { role: 'assistant', content: [] } }
    })
    // Stream and assistant frames must leave compaction untouched before status: null arrives.
    expect(activities).toEqual([{ turnId: 'turn-claude-1', text: 'Compacting the conversation' }])
    publisher.publish({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME + 300,
      message: { type: 'system', subtype: 'status', status: null }
    })

    // Retry activity survives subagent frames and background task progress, and clears on root stream or tool activity.
    publisher.publish({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME + 1_000,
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
    const countAfterRetry = activities.length
    publisher.publish({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME + 1_500,
      message: {
        type: 'stream_event',
        parent_tool_use_id: 'tool-subagent-1',
        event: { type: 'content_block_delta' }
      }
    })
    publisher.publish({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME + 2_000,
      message: {
        type: 'system',
        subtype: 'task_progress',
        task_id: 'bg-task-1',
        description: 'Indexing workspace'
      }
    })
    publisher.publish({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME + 2_500,
      message: {
        type: 'system',
        subtype: 'task_updated',
        task_id: 'bg-task-1',
        status: 'running'
      }
    })
    // Background task progress must not clear the active retry wait.
    expect(activities).toHaveLength(countAfterRetry)
    publisher.publish({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME + 13_000,
      message: {
        type: 'stream_event',
        event: { type: 'message_start' }
      }
    })
    publisher.publish({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME + 13_050,
      message: {
        type: 'stream_event',
        event: { type: 'content_block_delta' }
      }
    })

    // Root tool_progress also clears an active retry wait.
    publisher.publish({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME + 14_000,
      message: {
        type: 'system',
        subtype: 'api_retry',
        attempt: 2,
        max_retries: 10,
        retry_delay_ms: 5_000,
        error_status: 529,
        error: 'overloaded',
        session_id: 'claude-session-1',
        uuid: 'retry-uuid-2'
      }
    })
    publisher.publish({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME + 15_000,
      message: {
        type: 'tool_progress',
        tool_use_id: 'tool-1'
      }
    })

    expect(activities).toEqual([
      { turnId: 'turn-claude-1', text: 'Compacting the conversation' },
      null,
      {
        turnId: 'turn-claude-1',
        text: 'Rate limited · retrying (1/10)',
        retry: {
          kind: 'rate_limited',
          attempt: 1,
          maxAttempts: 10,
          retryAt: BASE_TIME + 13_000,
          rawMessage: '429 Too Many Requests'
        }
      },
      null,
      {
        turnId: 'turn-claude-1',
        text: 'Server busy · retrying (2/10)',
        retry: {
          kind: 'server_error',
          attempt: 2,
          maxAttempts: 10,
          retryAt: BASE_TIME + 19_000,
          rawMessage: '529 Overloaded'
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

  it('stamps liveRetryShown on root retries and keeps them hidden on reopen after recovery, while keeping older-host, subagent, and terminal failure rows', () => {
    // Claude host fallback stamps liveRetryShown only on root retries with an open turn, never on subagents.
    const claudeSink = createRecordingSink()
    const claudeFallback = createClaudeProviderFrameFallback(claudeSink.sink, 'acq-1', () => ({
      kind: 'turn',
      turnItemId: 'turn-item-1'
    }))
    const claudeRetryPayload = {
      type: 'system',
      subtype: 'api_retry',
      attempt: 1,
      max_retries: 10,
      retry_delay_ms: 12_000,
      error_status: 429,
      error: 'rate_limit'
    }
    claudeFallback.append(CLAUDE_API_RETRY_FRAME_KIND, claudeRetryPayload)
    claudeFallback.append(
      CLAUDE_API_RETRY_FRAME_KIND,
      claudeRetryPayload,
      undefined,
      undefined,
      undefined,
      () => ({
        agentId: 'sub-1',
        producerKind: 'agent',
        turnScope: { kind: 'turn', turnItemId: 'turn-item-1' }
      })
    )
    expect(claudeSink.written).toHaveLength(2)
    expect(claudeSink.written[0]).toMatchObject({ kind: 'status', liveRetryShown: true })
    expect(isAdmissibleAgentJournalItemBody(claudeSink.written[0])).toBe(true)
    expect(claudeSink.written[1]).not.toHaveProperty('liveRetryShown')

    // Real Claude translator: liveRetryShown is set only when live retry activity is also published.
    const startedSend = { clientMessageId: 'send-1', requestedAt: BASE_TIME }
    const noSourceSink = createRecordingSink()
    const noSourceTranslator = createClaudeJournalTranslator({ sink: noSourceSink.sink })
    noSourceTranslator.handle({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME + 100,
      startedSend,
      message: {
        ...claudeRetryPayload,
        // Missing session_id and uuid: cannot open a turn, so no live retry activity is published.
        parent_tool_use_id: null
      }
    })
    expect(noSourceSink.activities).toEqual([])
    const noSourceRetryRow = noSourceSink.written.find(
      (body) => body.kind === 'status' && body.failure?.kind === 'providerRetrying'
    )
    expect(noSourceRetryRow).toBeDefined()
    expect(noSourceRetryRow).not.toHaveProperty('liveRetryShown')

    // With session_id and uuid on a started send, live retry IS published and row IS stamped;
    // a child frame with empty parent_tool_use_id (unresolved link) neither publishes nor stamps.
    const translatorSink = createRecordingSink()
    const claudeTranslator = createClaudeJournalTranslator({ sink: translatorSink.sink })
    claudeTranslator.handle({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME + 200,
      startedSend,
      message: {
        ...claudeRetryPayload,
        session_id: 'claude-session-1',
        uuid: 'retry-turn-1',
        parent_tool_use_id: null
      }
    })
    const activitiesAfterRootRetry = translatorSink.activities.length
    expect(translatorSink.activities.at(-1)?.turnId).toBe('retry-turn-1')
    claudeTranslator.handle({
      type: 'message',
      sessionId: 'claude-session-1',
      observedAt: BASE_TIME + 300,
      message: {
        ...claudeRetryPayload,
        attempt: 2,
        session_id: 'claude-session-1',
        uuid: 'retry-child-1',
        parent_tool_use_id: ''
      }
    })
    expect(translatorSink.activities).toHaveLength(activitiesAfterRootRetry)
    const translatorRetryRows = translatorSink.written.filter(
      (body) => body.kind === 'status' && body.failure?.kind === 'providerRetrying'
    )
    expect(translatorRetryRows).toHaveLength(2)
    expect(translatorRetryRows[0]).toMatchObject({ kind: 'status', liveRetryShown: true })
    expect(translatorRetryRows[1]).not.toHaveProperty('liveRetryShown')

    // Codex translator stamps liveRetryShown only on primary-thread retries with an active turn.
    const codexSink = createRecordingSink()
    const codexTranslator = createCodexJournalTranslator({
      sink: codexSink.sink,
      sessionId: 's-codex',
      primaryThreadId: () => 'thread-root'
    })
    const codexRetryParams = {
      turnId: 'turn-codex-1',
      error: {
        message: 'Reconnecting... 2/5',
        codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } },
        additionalDetails: '429 Too Many Requests'
      },
      willRetry: true
    }
    codexTranslator.handle({
      type: 'notification',
      sessionId: 's-codex',
      threadId: 'thread-root',
      method: 'error',
      params: codexRetryParams,
      observedAt: BASE_TIME + 1_000
    })
    codexTranslator.handle({
      type: 'notification',
      sessionId: 's-codex',
      threadId: 'thread-subagent',
      method: 'error',
      params: codexRetryParams,
      observedAt: BASE_TIME + 1_100
    })
    expect(codexSink.written).toHaveLength(2)
    expect(codexSink.written[0]).toMatchObject({ kind: 'status', liveRetryShown: true })
    expect(isAdmissibleAgentJournalItemBody(codexSink.written[0])).toBe(true)
    expect(codexSink.written[1]).not.toHaveProperty('liveRetryShown')

    const makeItems = (liveRetryShown: boolean): AgentJournalRenderItem[] => [
      {
        itemId: 'user-1',
        sequence: 1,
        revision: 1,
        observedAt: BASE_TIME,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Fix backoff.' }] }
      },
      {
        itemId: 'turn-item-1',
        sequence: 2,
        revision: 1,
        observedAt: BASE_TIME + 100,
        body: {
          kind: 'status',
          text: '',
          turnLifecycle: {
            turnId: 'turn-1',
            state: 'completed',
            startedAt: BASE_TIME + 100,
            completedAt: BASE_TIME + 3_000
          }
        }
      },
      {
        itemId: 'claude-retry-root',
        sequence: 3,
        revision: 1,
        observedAt: BASE_TIME + 500,
        turnScope: { kind: 'turn', turnItemId: 'turn-item-1' },
        body: claudeApiRetryRowBody(claudeRetryPayload, { liveRetryShown })
      },
      {
        itemId: 'codex-retry-root',
        sequence: 4,
        revision: 1,
        observedAt: BASE_TIME + 1_000,
        turnScope: { kind: 'turn', turnItemId: 'turn-item-1' },
        body: codexProviderRetryRowBody(codexRetryParams, { liveRetryShown })
      },
      {
        itemId: 'subagent-retry',
        sequence: 5,
        revision: 1,
        observedAt: BASE_TIME + 1_500,
        turnScope: { kind: 'turn', turnItemId: 'turn-item-1' },
        agentId: 'sub-1',
        producerKind: 'agent',
        body: claudeApiRetryRowBody(claudeRetryPayload)
      },
      {
        itemId: 'assistant-1',
        sequence: 6,
        revision: 1,
        observedAt: BASE_TIME + 2_000,
        turnScope: { kind: 'turn', turnItemId: 'turn-item-1' },
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Recovered.' }] }
      },
      {
        itemId: 'terminal-failure',
        sequence: 7,
        revision: 1,
        observedAt: BASE_TIME + 2_500,
        turnScope: { kind: 'turn', turnItemId: 'turn-item-1' },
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

    const reopenAndProject = (items: AgentJournalRenderItem[], epoch: string) => {
      const reopened = reduceStructuredAgentSession(
        EMPTY_STRUCTURED_AGENT_SESSION,
        {
          type: 'event',
          event: {
            type: 'snapshot',
            sessionId: 's-reopen',
            fence: 2,
            activity: null,
            page: {
              sessionId: 's-reopen',
              epoch,
              direction: 'tail',
              items,
              removedItemIds: [],
              submissions: [],
              window: {
                oldest: { epoch, sequence: 1 },
                newest: { epoch, sequence: items.length },
                nextCursor: { epoch, sequence: items.length }
              },
              liveCursor: { epoch, sequence: items.length },
              hasOlder: false,
              hasNewer: false
            }
          }
        },
        BASE_TIME + 10_000
      )
      return createStructuredAgentSessionMessageProjection()(
        reopened.items,
        [],
        reopened.submissions
      )
    }

    // Older host / old saved chat (no liveRetryShown flag): keeps the collapsed root retry row plus subagent, reply, and terminal failure.
    expect(reopenAndProject(makeItems(false), 'e1').map((row) => row.id)).toEqual([
      'user-1',
      'codex-retry-root',
      'subagent-retry',
      'assistant-1',
      'terminal-failure'
    ])

    // Reopen after recovery on a fresh client / new epoch: stamped root retry rows stay hidden while subagent retry, reply, and terminal failure render.
    expect(reopenAndProject(makeItems(true), 'e2').map((row) => row.id)).toEqual([
      'user-1',
      'subagent-retry',
      'assistant-1',
      'terminal-failure'
    ])
  })
})
