import { describe, expect, it } from 'vitest'
import type { AgentSessionSubscribeEvent } from '../../../../shared/agent-session/agent-session-wire'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession
} from '../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { claudeProviderFrameActivity, codexProviderFrameActivity } from './provider-frame-activity'
import { mapProviderRetryTurnActivity } from './provider-retry-activity'

const BASE_TIME = 1_700_000_000_000

describe('provider retry classification', () => {
  it('classifies Claude DNS/connection failures and no_response timeouts as connection_error', () => {
    const dnsFailure = claudeProviderFrameActivity(
      'message:system:api_retry',
      {
        type: 'system',
        subtype: 'api_retry',
        attempt: 1,
        max_retries: 10,
        retry_delay_ms: 4_000,
        error_status: null,
        error: 'unknown',
        error_message: "Can't reach the API server — check your internet or DNS (ENOTFOUND)"
      },
      BASE_TIME
    )
    expect(dnsFailure).toEqual({
      text: 'Connection problem · retrying (1/10)',
      retry: {
        kind: 'connection_error',
        attempt: 1,
        maxAttempts: 10,
        retryAt: BASE_TIME + 4_000,
        rawMessage: "Can't reach the API server — check your internet or DNS (ENOTFOUND)"
      }
    })

    const refused = claudeProviderFrameActivity(
      'message:system:api_retry',
      {
        type: 'system',
        subtype: 'api_retry',
        attempt: 2,
        max_retries: 10,
        retry_delay_ms: 8_000,
        error_status: null,
        error: 'unknown',
        error_message: 'connect ECONNREFUSED 127.0.0.1:443'
      },
      BASE_TIME
    )
    expect(refused?.retry).toEqual({
      kind: 'connection_error',
      attempt: 2,
      maxAttempts: 10,
      retryAt: BASE_TIME + 8_000,
      rawMessage: 'connect ECONNREFUSED 127.0.0.1:443'
    })

    const firstByteTimeout = claudeProviderFrameActivity(
      'message:system:api_retry',
      {
        type: 'system',
        subtype: 'api_retry',
        attempt: 1,
        max_retries: 5,
        retry_delay_ms: 5_000,
        error_status: null,
        error: 'server_error',
        no_response: { timeout_ms: 30_000 }
      },
      BASE_TIME
    )
    expect(firstByteTimeout).toEqual({
      text: 'Connection problem · retrying (1/5)',
      retry: {
        kind: 'connection_error',
        attempt: 1,
        maxAttempts: 5,
        retryAt: BASE_TIME + 5_000,
        rawMessage: 'server_error'
      }
    })
  })

  it('distinguishes Claude 529/503 server_busy from other HTTP statuses with httpStatus and status-less server_error', () => {
    const busyCases: readonly [number, string, string][] = [
      [529, 'overloaded', '529 Overloaded'],
      [503, 'service_unavailable', '503 Service Unavailable']
    ]
    for (const [status, error, rawMessage] of busyCases) {
      const result = claudeProviderFrameActivity(
        'message:system:api_retry',
        {
          type: 'system',
          subtype: 'api_retry',
          attempt: 1,
          max_retries: 5,
          error_status: status,
          error
        },
        BASE_TIME
      )
      expect(result).toEqual({
        text: 'Server busy · retrying (1/5)',
        retry: {
          kind: 'server_busy',
          attempt: 1,
          maxAttempts: 5,
          rawMessage
        }
      })
    }

    const httpCases: readonly [number, string][] = [
      [500, '500 Internal Server Error'],
      [502, '502 Bad Gateway'],
      [504, '504 Gateway Timeout'],
      [408, '408 request_timeout']
    ]
    for (const [status, expectedRaw] of httpCases) {
      const result = claudeProviderFrameActivity(
        'message:system:api_retry',
        {
          type: 'system',
          subtype: 'api_retry',
          attempt: 2,
          max_retries: 5,
          error_status: status,
          error: status === 408 ? 'request_timeout' : 'server_error'
        },
        BASE_TIME
      )
      expect(result).toEqual({
        text: `Temporary error · retrying (HTTP ${status}, 2/5)`,
        retry: {
          kind: 'server_error',
          httpStatus: status,
          attempt: 2,
          maxAttempts: 5,
          rawMessage: expectedRaw
        }
      })
    }

    const statuslessServerError = claudeProviderFrameActivity(
      'message:system:api_retry',
      {
        type: 'system',
        subtype: 'api_retry',
        attempt: 1,
        max_retries: 3,
        error_status: null,
        error: 'server_error'
      },
      BASE_TIME
    )
    expect(statuslessServerError).toEqual({
      text: 'Temporary error · retrying (1/3)',
      retry: {
        kind: 'server_error',
        attempt: 1,
        maxAttempts: 3,
        rawMessage: 'server_error'
      }
    })
    expect(statuslessServerError?.retry).not.toHaveProperty('httpStatus')
  })

  it('classifies Codex responseStreamDisconnected (null, 503, 502) and bare serverOverloaded accurately', () => {
    const disconnectedNull = codexProviderFrameActivity(
      'error',
      {
        error: {
          message: 'Reconnecting... 1/5',
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } },
          additionalDetails: null
        },
        willRetry: true
      },
      undefined,
      BASE_TIME
    )
    expect(disconnectedNull).toEqual({
      text: 'Connection problem · retrying (1/5)',
      retry: {
        kind: 'connection_error',
        attempt: 1,
        maxAttempts: 5,
        rawMessage: 'Reconnecting... 1/5'
      }
    })

    const disconnected503 = codexProviderFrameActivity(
      'error',
      {
        error: {
          message: 'Reconnecting... 2/5',
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 503 } },
          additionalDetails: null
        },
        willRetry: true
      },
      undefined,
      BASE_TIME
    )
    expect(disconnected503).toEqual({
      text: 'Server busy · retrying (2/5)',
      retry: {
        kind: 'server_busy',
        attempt: 2,
        maxAttempts: 5,
        rawMessage: '503 Service Unavailable'
      }
    })

    const disconnected502 = codexProviderFrameActivity(
      'error',
      {
        error: {
          message: 'Reconnecting... 3/5',
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } },
          additionalDetails: null
        },
        willRetry: true
      },
      undefined,
      BASE_TIME
    )
    expect(disconnected502).toEqual({
      text: 'Temporary error · retrying (HTTP 502, 3/5)',
      retry: {
        kind: 'server_error',
        httpStatus: 502,
        attempt: 3,
        maxAttempts: 5,
        rawMessage: '502 Bad Gateway'
      }
    })

    const overloaded = codexProviderFrameActivity(
      'error',
      {
        error: {
          message: 'Reconnecting... 1/4',
          codexErrorInfo: 'serverOverloaded',
          additionalDetails: 'Upstream capacity exhausted'
        },
        willRetry: true
      },
      undefined,
      BASE_TIME
    )
    expect(overloaded).toEqual({
      text: 'Server busy · retrying (1/4)',
      retry: {
        kind: 'server_busy',
        attempt: 1,
        maxAttempts: 4,
        rawMessage: 'Upstream capacity exhausted'
      }
    })

    // Out-of-range HTTP status codes are ignored rather than treated as valid HTTP status.
    const outOfRange = codexProviderFrameActivity(
      'error',
      {
        error: {
          message: 'Reconnecting... 1/3',
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 999 } },
          additionalDetails: null
        },
        willRetry: true
      },
      undefined,
      BASE_TIME
    )
    expect(outOfRange).toEqual({
      text: 'Connection problem · retrying (1/3)',
      retry: {
        kind: 'connection_error',
        attempt: 1,
        maxAttempts: 3,
        rawMessage: 'Reconnecting... 1/3'
      }
    })
  })

  it('honors message fallbacks when HTTP status is absent', () => {
    const rateLimitMessages = ['HTTP 429', 'status code 429', '429 Too Many Requests']
    for (const rawMessage of rateLimitMessages) {
      expect(mapProviderRetryTurnActivity({ rawMessage }).retry.kind).toBe('rate_limited')
    }

    const serverBusyMessages = [
      'HTTP 529',
      'status: 529',
      '529 Overloaded',
      'HTTP 503',
      '503 Service Unavailable',
      'overloaded_error'
    ]
    for (const rawMessage of serverBusyMessages) {
      expect(mapProviderRetryTurnActivity({ rawMessage }).retry.kind).toBe('server_busy')
    }

    expect(
      mapProviderRetryTurnActivity({ error: 'api_error', rawMessage: 'fetch failed: ETIMEDOUT' })
        .retry.kind
    ).toBe('connection_error')
  })

  it('does not misclassify status-less connection errors containing bare 429 or 529 numbers', () => {
    const bareNumberConnectionErrors = [
      'connect ECONNREFUSED 127.0.0.1:529',
      'connect ECONNREFUSED 127.0.0.1:429',
      'socket hang up after 429 bytes',
      'socket hang up after 529 bytes'
    ]

    for (const message of bareNumberConnectionErrors) {
      expect(mapProviderRetryTurnActivity({ error: 'unknown', rawMessage: message })).toEqual({
        text: 'Connection problem · retrying',
        retry: {
          kind: 'connection_error',
          rawMessage: message
        }
      })

      expect(
        claudeProviderFrameActivity(
          'message:system:api_retry',
          {
            type: 'system',
            subtype: 'api_retry',
            error_status: null,
            error: 'unknown',
            error_message: message
          },
          BASE_TIME
        )
      ).toEqual({
        text: 'Connection problem · retrying',
        retry: {
          kind: 'connection_error',
          rawMessage: message
        }
      })
    }
  })

  it('treats an httpStatus change on retry activity as a non-noop batch in the session reducer', () => {
    const snapshot: AgentSessionSubscribeEvent = {
      type: 'snapshot',
      sessionId: 's1',
      fence: 1,
      hostNow: BASE_TIME,
      activity: {
        turnId: 'turn-1',
        text: 'Temporary error · retrying',
        retry: {
          kind: 'server_error',
          httpStatus: 500,
          attempt: 1,
          maxAttempts: 5,
          rawMessage: 'upstream failure'
        }
      },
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
        hostNow: BASE_TIME
      }
    }
    const state1 = reduceStructuredAgentSession(
      EMPTY_STRUCTURED_AGENT_SESSION,
      { type: 'event', event: snapshot },
      BASE_TIME
    )

    const batch: AgentSessionSubscribeEvent = {
      type: 'batch',
      sessionId: 's1',
      fence: 1,
      hostNow: BASE_TIME,
      activity: {
        turnId: 'turn-1',
        text: 'Temporary error · retrying',
        retry: {
          kind: 'server_error',
          httpStatus: 502,
          attempt: 1,
          maxAttempts: 5,
          rawMessage: 'upstream failure'
        }
      },
      batch: {
        cursor: { epoch: 'e1', sequence: 1 },
        items: [],
        removedItemIds: [],
        submissions: []
      }
    }
    const state2 = reduceStructuredAgentSession(state1, { type: 'event', event: batch }, BASE_TIME)
    expect(state2).not.toBe(state1)
    expect(state2.activity?.retry?.httpStatus).toBe(502)
  })
})
