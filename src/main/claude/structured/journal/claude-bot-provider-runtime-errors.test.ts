import { describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'

function createMemorySink() {
  const appended: { identity: unknown; body: Record<string, unknown> }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: captures appendItem calls for runtime failure assertions.
  const sink = {
    appendItem: vi.fn((identity: unknown, body: Record<string, unknown>) => {
      appended.push({ identity, body })
      return { accepted: true }
    }),
    appendTombstone: vi.fn(() => ({ accepted: true })),
    publish: vi.fn(),
    setTurnState: vi.fn(),
    setContextUsage: vi.fn(),
    journalSnapshot: vi.fn(() => null)
  } as unknown as StructuredAgentSessionEventSink
  return { sink, appended }
}

describe('Claude Bot provider runtime error classification (M-A10)', () => {
  it('classifies runtime 401, quota 400, and 429 rate-limit errors via classifyProviderHttpFailure and preserves request ID', () => {
    const { sink, appended } = createMemorySink()
    const translator = createClaudeJournalTranslator({
      sink,
      botProviderId: () => 'prov-runtime-1'
    })

    // 1. Runtime 401 authentication failure on assistant + its turn result
    translator.handle({
      type: 'message',
      sessionId: 'sess-1',
      observedAt: 1000,
      startsTurn: true,
      message: {
        type: 'assistant',
        session_id: 'claude-1',
        uuid: 'u-auth-1',
        user_message_uuid: 'turn-1',
        error: 'authentication_failed',
        api_error_status: 401,
        message: {
          role: 'assistant',
          content: [
            {
              type: 'text',
              text: 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key sk-ant-secret12345678"},"request_id":"req_runtime_401"}'
            }
          ]
        }
      }
    })
    translator.handle({
      type: 'message',
      sessionId: 'sess-1',
      observedAt: 1100,
      message: {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        session_id: 'claude-1',
        user_message_uuid: 'turn-1',
        api_error_status: 401,
        result:
          'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key sk-ant-secret12345678"},"request_id":"req_runtime_401"}'
      }
    })

    // 2. Runtime 400 credit balance / quota error on result
    translator.handle({
      type: 'message',
      sessionId: 'sess-1',
      observedAt: 2000,
      message: {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        session_id: 'claude-1',
        user_message_uuid: 'turn-2',
        api_error_status: 400,
        result:
          'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."},"request_id":"req_runtime_quota"}'
      }
    })

    // 3. Runtime 429 rate limit error on result
    translator.handle({
      type: 'message',
      sessionId: 'sess-1',
      observedAt: 3000,
      message: {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        session_id: 'claude-1',
        user_message_uuid: 'turn-3',
        api_error_status: 429,
        result:
          'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"Number of request tokens exceeded rate limit"},"request_id":"req_runtime_429"}'
      }
    })

    const texts = appended
      .map((entry) => (typeof entry.body.text === 'string' ? entry.body.text : ''))
      .filter(Boolean)

    expect(texts.some((t) => t.includes('[auth_failed]') && t.includes('req_runtime_401'))).toBe(
      true
    )
    expect(texts.some((t) => t.includes('sk-ant-secret12345678'))).toBe(false)
    expect(
      texts.some((t) => t.includes('[quota_exceeded]') && t.includes('req_runtime_quota'))
    ).toBe(true)
    expect(texts.some((t) => t.includes('[rate_limited]') && t.includes('req_runtime_429'))).toBe(
      true
    )
  })

  it('keeps ordinary host_default Claude runtime auth failure wording unchanged when botProviderId is absent', () => {
    const { sink, appended } = createMemorySink()
    const translator = createClaudeJournalTranslator({ sink })

    translator.handle({
      type: 'message',
      sessionId: 'sess-normal',
      observedAt: 1000,
      startsTurn: true,
      message: {
        type: 'assistant',
        session_id: 'claude-normal',
        uuid: 'u-normal-1',
        error: 'authentication_failed',
        api_error_status: 401,
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Invalid API key' }]
        }
      }
    })

    const texts = appended
      .map((entry) => (typeof entry.body.text === 'string' ? entry.body.text : ''))
      .filter(Boolean)
    expect(texts.some((t) => t.includes('[auth_failed]'))).toBe(false)
    expect(texts.length).toBeGreaterThan(0)
  })
})
