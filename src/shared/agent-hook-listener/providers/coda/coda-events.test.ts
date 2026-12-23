import { expect, it } from 'vitest'
import {
  admitLegacyAgentStatus,
  createHookListenerState,
  type HookListenerState
} from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'

function codaHook(state: HookListenerState, payload: Record<string, unknown>) {
  return normalizeHookPayload(
    state,
    'coda',
    { paneKey: PANE_KEY, env: 'env-1', payload: JSON.stringify(payload) },
    'env-1'
  )
}

function admit(state: HookListenerState, row: NonNullable<ReturnType<typeof codaHook>>) {
  admitLegacyAgentStatus(state, 'main-status-update', row, {
    kind: 'current-producer',
    servingReadiness: { servingReady: true }
  })
}

// A failed turn's verdict must survive the later SessionEnd, which carries no error status.
it('carries a failed Stop verdict through SessionEnd', () => {
  const state = createHookListenerState()
  admit(state, codaHook(state, { hook_event_name: 'UserPromptSubmit', session_id: 's1' })!)
  admit(
    state,
    codaHook(state, { hook_event_name: 'Stop', session_id: 's1', status: 'error', error: 'boom' })!
  )
  const endRow = codaHook(state, { hook_event_name: 'SessionEnd', session_id: 's1' })
  expect(endRow?.payload.mainAgent?.outcome).toBe('failure')
})

// A fresh session must not inherit the previous session's failed-turn verdict.
it('clears a failed verdict on SessionStart', () => {
  const state = createHookListenerState()
  admit(state, codaHook(state, { hook_event_name: 'UserPromptSubmit', session_id: 's1' })!)
  admit(
    state,
    codaHook(state, { hook_event_name: 'Stop', session_id: 's1', status: 'error', error: 'boom' })!
  )
  admit(state, codaHook(state, { hook_event_name: 'SessionEnd', session_id: 's1' })!)
  expect(state.lastStatusByPaneKey.get(PANE_KEY)?.payload.mainAgent?.outcome).toBe('failure')
  codaHook(state, { hook_event_name: 'SessionStart', session_id: 's2' })
  expect(state.lastStatusByPaneKey.has(PANE_KEY)).toBe(false)
})

// A failed turn's error text must not resurface as the reply of the next session.
it('drops the failed turn error text on SessionStart', () => {
  const state = createHookListenerState()
  admit(state, codaHook(state, { hook_event_name: 'UserPromptSubmit', session_id: 's1' })!)
  admit(
    state,
    codaHook(state, { hook_event_name: 'Stop', session_id: 's1', status: 'error', error: 'boom' })!
  )
  admit(state, codaHook(state, { hook_event_name: 'SessionEnd', session_id: 's1' })!)
  codaHook(state, { hook_event_name: 'SessionStart', session_id: 's2' })
  admit(state, codaHook(state, { hook_event_name: 'UserPromptSubmit', session_id: 's2' })!)
  const row = codaHook(state, { hook_event_name: 'Stop', session_id: 's2' })
  expect(row?.payload.lastAssistantMessage).toBeUndefined()
})
