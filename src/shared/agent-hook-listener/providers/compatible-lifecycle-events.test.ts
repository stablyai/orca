import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHookListenerState } from '../listener-state'
import { normalizeHookPayload } from '../normalization/normalize-hook-payload'
import { upsertBoundedAgentHookStatus } from '../state/agent-hook-status-cache'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
const NOW = Date.parse('2026-10-15T12:00:00.000Z')

describe('compatible lifecycle StopFailure preservation', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function send(
    state: ReturnType<typeof createHookListenerState>,
    source: 'qoder' | 'qoder-cn' | 'codebuddy',
    payload: Record<string, unknown>
  ) {
    const row = normalizeHookPayload(
      state,
      source,
      {
        paneKey: PANE_KEY,
        env: 'env-1',
        payload: JSON.stringify({ session_id: 'sess-1', ...payload })
      },
      'env-1'
    )
    if (row) {
      upsertBoundedAgentHookStatus(state, row)
    }
    return row?.payload ?? null
  }

  it.each([
    [
      'qoder',
      {
        error: 'rate_limit',
        last_assistant_message:
          'Usage limit reached for Qwen3.8-Max.\nAccess resets at 3:00 PM (UTC).'
      },
      'Usage limit reached for Qwen3.8-Max.\nAccess resets at 3:00 PM (UTC).',
      Date.parse('2026-10-15T15:00:00.000Z')
    ],
    [
      'qoder',
      {
        error: 'rate_limit',
        error_details:
          'Usage limit reached for claude-sonnet-4.5. Access resets at 2026-10-15 15:00 (UTC).'
      },
      'Usage limit reached for claude-sonnet-4.5. Access resets at 2026-10-15 15:00 (UTC).',
      Date.parse('2026-10-15T15:00:00.000Z')
    ],
    [
      'qoder-cn',
      {
        error: 'rate_limit',
        last_assistant_message:
          'Qwen3.8-Max 的用量已达上限。\n访问额度将于 2026-10-15 15:00 (UTC) 重置。'
      },
      'Qwen3.8-Max 的用量已达上限。\n访问额度将于 2026-10-15 15:00 (UTC) 重置。',
      Date.parse('2026-10-15T15:00:00.000Z')
    ],
    [
      'qoder-cn',
      {
        error: 'rate_limit',
        message: 'Qwen3.8-Max 的用量已达上限。访问额度将于 2026年10月15日 15:00 (UTC) 重置。'
      },
      'Qwen3.8-Max 的用量已达上限。访问额度将于 2026年10月15日 15:00 (UTC) 重置。',
      Date.parse('2026-10-15T15:00:00.000Z')
    ],
    [
      'qoder',
      {
        error_details:
          'Usage limit reached for Qwen3.8-Max.\nAccess resets at 2026-10-15T15:00:00Z.'
      },
      'Usage limit reached for Qwen3.8-Max.\nAccess resets at 2026-10-15T15:00:00Z.',
      Date.parse('2026-10-15T15:00:00.000Z')
    ]
  ] as const)(
    'preserves usage-limit failure details and reset time for %s StopFailure',
    (source, fields, expectedMessage, expectedResetsAt) => {
      vi.useFakeTimers({ toFake: ['Date'], now: NOW })
      const state = createHookListenerState()
      send(state, source, { hook_event_name: 'UserPromptSubmit', prompt: 'fix tests' })
      const row = send(state, source, { hook_event_name: 'StopFailure', ...fields })
      expect(row).toMatchObject({
        state: 'done',
        agentType: source,
        lastAssistantMessage: expectedMessage,
        mainAgent: {
          state: 'done',
          outcome: 'failure',
          failure: {
            error: 'rate_limit',
            message: expectedMessage,
            resetsAt: expectedResetsAt,
            usageLimit: { resetsAt: expectedResetsAt }
          }
        }
      })

      const ended = send(state, source, { hook_event_name: 'SessionEnd', reason: 'exit' })
      expect(ended?.mainAgent?.failure).toEqual(row?.mainAgent?.failure)
    }
  )

  it('preserves non-limit failure details without fabricating a usage limit', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    const state = createHookListenerState()
    send(state, 'qoder', { hook_event_name: 'UserPromptSubmit', prompt: 'hello' })

    const auth = send(state, 'qoder', {
      hook_event_name: 'StopFailure',
      error: 'authentication_failed',
      last_assistant_message: 'Please log in again.'
    })
    expect(auth?.mainAgent?.failure).toEqual({
      error: 'authentication_failed',
      message: 'Please log in again.'
    })

    const throttle = send(state, 'qoder', {
      hook_event_name: 'StopFailure',
      error: 'rate_limit',
      last_assistant_message: 'Too many requests, please retry shortly.'
    })
    expect(throttle?.mainAgent?.failure).toEqual({
      error: 'rate_limit',
      message: 'Too many requests, please retry shortly.'
    })
  })

  it('keeps bare StopFailure without error details valid for compatible providers', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    for (const source of ['qoder', 'qoder-cn', 'codebuddy'] as const) {
      const state = createHookListenerState()
      send(state, source, { hook_event_name: 'UserPromptSubmit', prompt: 'hello' })
      const row = send(state, source, { hook_event_name: 'StopFailure' })
      expect(row?.mainAgent).toEqual({
        state: 'done',
        outcome: 'failure',
        stateStartedAt: NOW
      })
    }
  })
})
