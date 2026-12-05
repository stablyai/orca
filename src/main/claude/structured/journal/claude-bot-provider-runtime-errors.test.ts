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

  it('redacts injected provider key and sk-ant-* patterns from journal providerFrame.payload and all fallback rows (R1)', () => {
    const { sink, appended } = createMemorySink()
    const customInjectedKey = 'gw_live_custom_provider_secret_987654321'
    const anthropicKey = 'sk-ant-api03-RAWFRAMELEAKTEST99999999'
    const translator = createClaudeJournalTranslator({
      sink,
      botProviderId: () => 'prov-r1',
      botProviderSecrets: () => [customInjectedKey]
    })

    // Result-only failure frame (no prior assistant failure row -> goes to providerFallback.append)
    translator.handle({
      type: 'message',
      sessionId: 'sess-r1',
      observedAt: 1000,
      message: {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        session_id: 'claude-r1',
        user_message_uuid: 'turn-r1-1',
        api_error_status: 401,
        result: `API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid key ${customInjectedKey} and ${anthropicKey}"}}`,
        errors: [`Rejected ${customInjectedKey} / ${anthropicKey}`]
      }
    })

    // Unmodeled/unknown fallback frame containing secrets
    translator.handle({
      type: 'message',
      sessionId: 'sess-r1',
      observedAt: 2000,
      message: {
        type: 'system',
        subtype: 'custom_provider_warning',
        session_id: 'claude-r1',
        message: `Proxy rejected ${customInjectedKey} (${anthropicKey})`
      }
    })

    expect(appended.length).toBeGreaterThan(0)
    const serialized = JSON.stringify(appended)
    expect(serialized).not.toContain(customInjectedKey)
    expect(serialized).not.toContain(anthropicKey)
    expect(serialized).toContain('[REDACTED]')
  })

  it('redacts assistant error frames whose api_error or error tag yields no HTTP status in provider mode (N4a)', () => {
    const { sink, appended } = createMemorySink()
    const customInjectedKey = 'gw_live_n4a_secret_token_777888'
    const anthropicKey = 'sk-ant-api03-N4ALEAKEDASSISTANT9999'
    const translator = createClaudeJournalTranslator({
      sink,
      botProviderId: () => 'prov-n4a',
      botProviderSecrets: () => [customInjectedKey]
    })

    translator.handle({
      type: 'message',
      sessionId: 'sess-n4a',
      observedAt: 1000,
      startsTurn: true,
      message: {
        type: 'assistant',
        session_id: 'claude-n4a',
        uuid: 'u-n4a-1',
        api_error: 'gateway_unknown_error',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'text',
              text: `Gateway rejected key ${customInjectedKey} and ${anthropicKey} for task-runner-configuration`
            }
          ]
        }
      }
    })

    translator.handle({
      type: 'message',
      sessionId: 'sess-n4a',
      observedAt: 2000,
      message: {
        type: 'assistant',
        session_id: 'claude-n4a',
        uuid: 'u-n4a-2',
        error: 'provider_unspecified_failure',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: `Upstream echoed ${customInjectedKey}` }]
        }
      }
    })

    expect(appended.length).toBeGreaterThanOrEqual(2)
    const serialized = JSON.stringify(appended)
    expect(serialized).not.toContain(customInjectedKey)
    expect(serialized).not.toContain(anthropicKey)
    expect(serialized).toContain('[REDACTED]')
    expect(serialized).toContain('task-runner-configuration')
  })

  it('keeps ordinary non-provider session journal text and fallback frames completely unchanged including sk- substrings (N5)', () => {
    const { sink, appended } = createMemorySink()
    const translator = createClaudeJournalTranslator({ sink })

    const ordinarySample =
      'Discussing task-runner-configuration and example key sk-ant-api03-ORDINARYDOC123456'
    translator.handle({
      type: 'provider-frame',
      sessionId: 'sess-ordinary-n5',
      kind: 'message:custom:ordinary_note',
      payload: {
        message: ordinarySample
      }
    })

    expect(appended.length).toBeGreaterThan(0)
    const serialized = JSON.stringify(appended)
    expect(serialized).toContain('task-runner-configuration')
    expect(serialized).toContain('sk-ant-api03-ORDINARYDOC123456')
    expect(serialized).not.toContain('[REDACTED]')
  })

  it('redacts secrets embedded in request_id before writing runtime provider errors to the journal', () => {
    const { sink, appended } = createMemorySink()
    const fakeKey = 'gw_live_journal_reqid_secret_445566'
    const translator = createClaudeJournalTranslator({
      sink,
      botProviderId: () => 'prov-reqid-journal',
      botProviderSecrets: () => [fakeKey]
    })

    translator.handle({
      type: 'message',
      sessionId: 'sess-reqid-journal',
      observedAt: 1000,
      startsTurn: true,
      message: {
        type: 'assistant',
        session_id: 'claude-reqid-1',
        uuid: 'u-reqid-1',
        user_message_uuid: 'turn-reqid-1',
        error: 'authentication_failed',
        api_error_status: 401,
        request_id: `req_upstream_${fakeKey}`,
        message: {
          role: 'assistant',
          content: [
            {
              type: 'text',
              text: 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"unauthorized"}}'
            }
          ]
        }
      }
    })

    expect(appended.length).toBeGreaterThan(0)
    const serialized = JSON.stringify(appended)
    expect(serialized).not.toContain(fakeKey)
    expect(serialized).toContain('[REDACTED]')
  })

  it('redacts active provider API key from persisted quota usage-limit terminal failure rows', () => {
    const { sink, appended } = createMemorySink()
    const fakeKey = 'gw_live_quota_result_secret_112233'
    const translator = createClaudeJournalTranslator({
      sink,
      botProviderId: () => 'prov-quota-secret',
      botProviderSecrets: () => [fakeKey]
    })

    // Open a root turn so endedTurnIdentity is set and writeClaudeTerminalFailure persists the usageLimit row.
    translator.handle({
      type: 'message',
      sessionId: 'sess-quota-secret',
      observedAt: 1000,
      startsTurn: true,
      message: {
        type: 'user',
        session_id: 'claude-quota-1',
        uuid: 'u-quota-user-1',
        parent_tool_use_id: null,
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'hello' }]
        }
      }
    })

    translator.handle({
      type: 'message',
      sessionId: 'sess-quota-secret',
      observedAt: 1100,
      message: {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        session_id: 'claude-quota-1',
        user_message_uuid: 'u-quota-user-1',
        api_error_status: 429,
        result: `All available accounts have exhausted a shared session or weekly usage limit for key ${fakeKey}; earliest reset at 2026-12-06T00:00:00Z`
      }
    })

    const warningRows = appended.filter(
      (entry) => entry.body.kind === 'status' && entry.body.tone === 'warning'
    )
    expect(warningRows.length).toBeGreaterThan(0)
    const serialized = JSON.stringify(appended)
    expect(serialized).not.toContain(fakeKey)
    expect(serialized).toContain('[REDACTED]')
  })

  it('redacts active provider API key from unmodeled content types in providerFrame.kind and fallback status text', () => {
    const { sink, appended } = createMemorySink()
    const fakeKey = 'gw_live_unmodeled_kind_secret_445566'
    const translator = createClaudeJournalTranslator({
      sink,
      botProviderId: () => 'prov-kind-secret',
      botProviderSecrets: () => [fakeKey]
    })

    translator.handle({
      type: 'message',
      sessionId: 'sess-kind-secret',
      observedAt: 1000,
      startsTurn: true,
      message: {
        type: 'assistant',
        session_id: 'claude-kind-1',
        uuid: 'u-kind-1',
        message: {
          role: 'assistant',
          content: [
            {
              type: `vendor_chunk_${fakeKey}`,
              opaque: `token=${fakeKey}`
            }
          ]
        }
      }
    })

    // Also cover a raw provider-frame without explicit display text (where status text embeds providerFrame.kind).
    translator.handle({
      type: 'provider-frame',
      sessionId: 'sess-kind-secret',
      kind: `message:custom:${fakeKey}`,
      payload: { code: 'unhandled' }
    })

    expect(appended.length).toBeGreaterThanOrEqual(2)
    const serialized = JSON.stringify(appended)
    expect(serialized).not.toContain(fakeKey)
    expect(serialized).toContain('[REDACTED]')
  })

  it('redacts active provider API key from pooled usage-limit assistant frames without api_error fields', () => {
    const { sink, appended } = createMemorySink()
    const fakeKey = 'gw_live_pooled_assistant_no_api_error_778899'
    const translator = createClaudeJournalTranslator({
      sink,
      botProviderId: () => 'prov-pooled-assistant',
      botProviderSecrets: () => [fakeKey]
    })

    translator.handle({
      type: 'message',
      sessionId: 'sess-pooled-assistant',
      observedAt: 1000,
      startsTurn: true,
      message: {
        type: 'assistant',
        session_id: 'claude-pooled-1',
        uuid: 'u-pooled-assistant-1',
        parent_tool_use_id: null,
        message: {
          role: 'assistant',
          content: [
            {
              type: 'text',
              text: `API Error: Request rejected (429) · All available accounts have exhausted a shared session or weekly usage limit for key ${fakeKey}. Earliest reset at 2026-12-06T00:00:00Z.`
            }
          ]
        }
      }
    })

    const warningRows = appended.filter(
      (entry) => entry.body.kind === 'status' && entry.body.tone === 'warning'
    )
    expect(warningRows.length).toBeGreaterThan(0)
    const serialized = JSON.stringify(appended)
    expect(serialized).not.toContain(fakeKey)
    expect(serialized).toContain('[REDACTED]')
  })

  it('redacts active provider API key from compact_error compactionFailure detail reaching terminal failure rows via usageLimits.result', () => {
    const fixedNowMs = Date.parse('2026-12-05T12:00:00Z')
    vi.useFakeTimers()
    vi.setSystemTime(fixedNowMs)
    try {
      const { sink, appended } = createMemorySink()
      const fakeKey = 'gw_live_compact_error_secret_334455'
      const translator = createClaudeJournalTranslator({
        sink,
        botProviderId: () => 'prov-compact-secret',
        botProviderSecrets: () => [fakeKey]
      })

      translator.beginCommand({
        clientMessageId: 'cmd-compact-1',
        turnId: 'turn-compact-1',
        providerSessionId: 'claude-compact-1',
        sentUuid: 'u-compact-sent-1',
        identity: { provider: 'claude', sessionId: 'claude-compact-1', uuid: 'u-compact-cmd-1' },
        resultIdentity: {
          provider: 'claude',
          sessionId: 'claude-compact-1',
          uuid: 'u-compact-res-1'
        },
        running: {
          kind: 'turn',
          turnId: 'turn-compact-1',
          state: 'running',
          startedAt: 1000
        }
      })

      // Record a rejecting rate limit during the command so usageLimits.result handles the failure
      translator.handle({
        type: 'message',
        sessionId: 'sess-compact-secret',
        observedAt: 1050,
        message: {
          type: 'rate_limit_event',
          session_id: 'claude-compact-1',
          rate_limit_info: {
            rateLimitType: 'five_hour',
            status: 'rejected',
            resetsAt: Math.floor(fixedNowMs / 1000) + 3600
          }
        }
      })

      // Earlier system frame carries compact_error containing the active provider key
      translator.handle({
        type: 'message',
        sessionId: 'sess-compact-secret',
        observedAt: 1080,
        message: {
          type: 'system',
          subtype: 'status',
          session_id: 'claude-compact-1',
          uuid: 'u-compact-fail-1',
          parent_tool_use_id: null,
          compact_result: 'failed',
          compact_error: `API Error: 429 compaction rejected for key ${fakeKey}`
        }
      })

      // Command result frame routes compactionFailure.detail.text through usageLimits.result -> terminal failure row
      translator.handle({
        type: 'message',
        sessionId: 'sess-compact-secret',
        observedAt: 1100,
        message: {
          type: 'result',
          subtype: 'success',
          is_error: false,
          session_id: 'claude-compact-1',
          user_message_uuid: 'u-compact-sent-1',
          api_error_status: 429,
          result: ''
        }
      })

      const warningRows = appended.filter(
        (entry) => entry.body.kind === 'status' && entry.body.tone === 'warning'
      )
      expect(warningRows.length).toBeGreaterThan(0)
      const serialized = JSON.stringify(appended)
      expect(serialized).not.toContain(fakeKey)
      expect(serialized).toContain('[REDACTED]')
    } finally {
      vi.useRealTimers()
    }
  })
})
