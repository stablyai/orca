import { expect, it } from 'vitest'
import { agentMainAgentVerdict } from '../../../agent-status/lifecycle/agent-main-agent-verdict'
import {
  admitLegacyAgentStatus,
  createHookListenerState,
  type HookListenerState
} from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'

function cursorHook(state: HookListenerState, payload: Record<string, unknown>) {
  return normalizeHookPayload(
    state,
    'cursor',
    { paneKey: PANE_KEY, env: 'env-1', payload: JSON.stringify(payload) },
    'env-1'
  )
}

it('marks a Cursor stop with status error as failed and status aborted as cancelled', () => {
  const verdictFor = (status: string) => {
    const row = cursorHook(createHookListenerState(), {
      hook_event_name: 'stop',
      status,
      loop_count: 0
    })
    expect(row?.payload.state).toBe('done')
    return agentMainAgentVerdict(row!.payload)
  }

  expect(verdictFor('error')).toBe('failure')
  expect(verdictFor('aborted')).toBe('cancellation')
  expect(verdictFor('completed')).toBeNull()
})

it('keeps the failure verdict when Cursor sends afterAgentResponse after an errored stop', () => {
  const state = createHookListenerState()
  const stop = cursorHook(state, { hook_event_name: 'stop', status: 'error', loop_count: 0 })
  admitLegacyAgentStatus(state, 'main-status-update', stop!, {
    kind: 'current-producer',
    servingReadiness: { servingReady: true }
  })

  const lateResponse = cursorHook(state, {
    hook_event_name: 'afterAgentResponse',
    text: 'partial reply'
  })

  expect(lateResponse?.payload.state).toBe('done')
  expect(agentMainAgentVerdict(lateResponse!.payload)).toBe('failure')
})

it('keeps the cancellation verdict when Cursor sends afterAgentResponse after an aborted stop', () => {
  const state = createHookListenerState()
  const stop = cursorHook(state, { hook_event_name: 'stop', status: 'aborted', loop_count: 0 })
  admitLegacyAgentStatus(state, 'main-status-update', stop!, {
    kind: 'current-producer',
    servingReadiness: { servingReady: true }
  })

  const late = cursorHook(state, { hook_event_name: 'afterAgentResponse', text: 'partial reply' })

  expect(late?.payload.state).toBe('done')
  expect(late?.payload.interrupted).toBe(true)
  expect(agentMainAgentVerdict(late!.payload)).toBe('cancellation')
})

function claudeCompatHook(state: HookListenerState, payload: Record<string, unknown>) {
  return normalizeHookPayload(
    state,
    'claude',
    { paneKey: PANE_KEY, tabId: 'tab-1', env: 'env-1', payload },
    'env-1'
  )
}

it('normalizes Cursor compatibility events with cursor_version delivered on /hook/claude (#14630)', () => {
  const version = '2026.08.11-e8db854'
  const cases: [Record<string, unknown>, string, boolean][] = [
    [
      {
        hook_event_name: 'beforeSubmitPrompt',
        cursor_version: version,
        conversation_id: 'conv-1',
        prompt: 'add a README'
      },
      'working',
      true
    ],
    [
      { hook_event_name: 'preToolUse', cursor_version: version, tool_name: 'Bash' },
      'working',
      false
    ],
    [
      { hook_event_name: 'postToolUse', cursor_version: version, tool_name: 'Bash' },
      'working',
      false
    ],
    [
      { hook_event_name: 'postToolUseFailure', cursor_version: version, tool_name: 'Bash' },
      'working',
      false
    ],
    [
      { hook_event_name: 'beforeShellExecution', cursor_version: version, command: 'ls' },
      'working',
      false
    ],
    [
      { hook_event_name: 'beforeMCPExecution', cursor_version: version, tool_name: 'mcp' },
      'working',
      false
    ],
    [
      { hook_event_name: 'afterAgentResponse', cursor_version: version, text: 'working reply' },
      'working',
      false
    ],
    [{ hook_event_name: 'stop', cursor_version: version, status: 'error' }, 'done', false],
    [{ hook_event_name: 'sessionEnd', cursor_version: version }, 'done', false]
  ]

  for (const [payload, expectedState, expectPrompt] of cases) {
    const event = claudeCompatHook(createHookListenerState(), payload)
    expect(event?.source, String(payload.hook_event_name)).toBe('cursor')
    expect(event?.payload.agentType, String(payload.hook_event_name)).toBe('cursor')
    expect(event?.payload.state, String(payload.hook_event_name)).toBe(expectedState)
    expect(event?.claudeRunningNonAgentTask, String(payload.hook_event_name)).toBeUndefined()
    if (expectPrompt) {
      expect(event?.payload.prompt).toBe('add a README')
      expect(event?.hasExplicitPrompt).toBe(true)
      expect(event?.providerSession?.id).toBe('conv-1')
    }
    if (payload.hook_event_name === 'stop') {
      expect(agentMainAgentVerdict(event!.payload)).toBe('failure')
    }
  }
})

it('leaves sessionStart idle on /hook/claude with cursor_version while keeping native /hook/cursor unchanged (#14630)', () => {
  const compatState = createHookListenerState()
  expect(
    claudeCompatHook(compatState, {
      hook_event_name: 'sessionStart',
      cursor_version: '2026.08.11-e8db854'
    })
  ).toBeNull()
  expect(compatState.lastStatusByPaneKey.size).toBe(0)

  const nativeEvent = cursorHook(createHookListenerState(), { hook_event_name: 'sessionStart' })
  expect(nativeEvent?.source).toBe('cursor')
  expect(nativeEvent?.payload.state).toBe('working')
})

it('retains Claude semantics for genuine Claude events even if cursor_version is present (#14630)', () => {
  for (const hookEventName of ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop']) {
    const event = claudeCompatHook(createHookListenerState(), {
      hook_event_name: hookEventName,
      cursor_version: '2026.08.11-e8db854',
      prompt: 'claude prompt',
      tool_name: 'Bash'
    })
    expect(event?.source, hookEventName).toBe('claude')
    expect(event?.payload.agentType, hookEventName).toBe('claude')
  }
})

it('fails closed for Cursor-looking events on /hook/claude without valid cursor_version (#14630)', () => {
  for (const cursorVersion of [undefined, '', '   ', 123]) {
    const payload: Record<string, unknown> = {
      hook_event_name: 'beforeSubmitPrompt',
      prompt: 'should drop'
    }
    if (cursorVersion !== undefined) {
      payload.cursor_version = cursorVersion
    }
    expect(claudeCompatHook(createHookListenerState(), payload)).toBeNull()
  }
})

it('keeps a single pane row when the same event arrives via /hook/claude compat then /hook/cursor (#14630)', () => {
  const state = createHookListenerState()
  const payload = {
    hook_event_name: 'beforeSubmitPrompt',
    cursor_version: '2026.08.11-e8db854',
    prompt: 'add a README'
  }
  const compat = claudeCompatHook(state, payload)
  expect(compat?.source).toBe('cursor')
  admitLegacyAgentStatus(state, 'main-status-update', compat!, {
    kind: 'current-producer',
    servingReadiness: { servingReady: true }
  })

  const native = cursorHook(state, payload)
  expect(native?.source).toBe('cursor')
  admitLegacyAgentStatus(state, 'main-status-update', native!, {
    kind: 'current-producer',
    servingReadiness: { servingReady: true }
  })

  expect(state.lastStatusByPaneKey.size).toBe(1)
  expect(state.lastStatusByPaneKey.get(PANE_KEY)?.payload.agentType).toBe('cursor')
})
