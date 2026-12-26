import { expect, it } from 'vitest'
import { createHookListenerState, type HookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import { upsertBoundedAgentHookStatus } from '../../state/agent-hook-status-cache'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
const EARLIER_THREAD = '019a8f4b-2c1d-7e00-9a00-00000000000a'
const RESUMED_THREAD = '019a8f4b-2c1d-7e00-9a00-00000000000b'
const HIDDEN_THREAD = '019a8f4b-2c1d-7e00-9a00-00000000000c'

function startThread(
  state: HookListenerState,
  sessionId: string,
  source: 'startup' | 'resume',
  transcriptPath: string | null
): void {
  const row = normalizeHookPayload(
    state,
    'codex',
    {
      paneKey: PANE_KEY,
      env: 'env-1',
      payload: JSON.stringify({
        hook_event_name: 'SessionStart',
        session_id: sessionId,
        source,
        transcript_path: transcriptPath
      })
    },
    'env-1'
  )
  if (row) {
    upsertBoundedAgentHookStatus(state, row)
  }
}

function paneThread(state: HookListenerState): string | undefined {
  return state.lastStatusByPaneKey.get(PANE_KEY)?.providerSession?.id
}

it('lets a resumed thread take the pane from the thread it held', () => {
  const state = createHookListenerState()
  startThread(state, EARLIER_THREAD, 'startup', `/rollouts/${EARLIER_THREAD}.jsonl`)

  startThread(state, RESUMED_THREAD, 'resume', null)

  expect(paneThread(state)).toBe(RESUMED_THREAD)
})

it('still refuses a hidden thread start the pane can tell apart', () => {
  const state = createHookListenerState()
  startThread(state, EARLIER_THREAD, 'startup', `/rollouts/${EARLIER_THREAD}.jsonl`)

  startThread(state, HIDDEN_THREAD, 'startup', null)

  expect(paneThread(state)).toBe(EARLIER_THREAD)
})
