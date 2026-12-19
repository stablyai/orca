import { expect, it } from 'vitest'
import { agentMainAgentVerdict } from '../../../agent-status/lifecycle/agent-main-agent-verdict'
import {
  admitLegacyAgentStatus,
  createHookListenerState,
  type HookListenerState
} from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import { reduceHostTurnEnd } from '../../state/agent-hook-turn-end-timing'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'

function copilotHook(state: HookListenerState, payload: Record<string, unknown>) {
  return normalizeHookPayload(
    state,
    'copilot',
    { paneKey: PANE_KEY, env: 'env-1', payload: JSON.stringify(payload) },
    'env-1'
  )
}

function errorOccurred(recoverable: boolean) {
  return {
    hook_event_name: 'ErrorOccurred',
    error: { message: 'Model request failed', name: 'APIError' },
    recoverable
  }
}

it('marks a Copilot turn that ends on a non-recoverable error as failed and keeps a recoverable one working', () => {
  const rowFor = (recoverable: boolean) =>
    copilotHook(createHookListenerState(), errorOccurred(recoverable))!.payload

  const failed = rowFor(false)
  expect(failed.state).toBe('done')
  expect(agentMainAgentVerdict(failed)).toBe('failure')

  const recovering = rowFor(true)
  expect(recovering.state).toBe('working')
  expect(agentMainAgentVerdict(recovering)).toBeNull()
})

it('keeps the failure verdict when Copilot ends the session after a non-recoverable error', () => {
  const state = createHookListenerState()
  admitLegacyAgentStatus(state, 'main-status-update', copilotHook(state, errorOccurred(false))!, {
    kind: 'current-producer',
    servingReadiness: { servingReady: true }
  })

  const sessionEnd = copilotHook(state, { hook_event_name: 'SessionEnd', reason: 'error' })

  expect(sessionEnd?.payload.state).toBe('done')
  expect(agentMainAgentVerdict(sessionEnd!.payload)).toBe('failure')
})

it('identifies a Copilot turn end on non-recoverable ErrorOccurred', () => {
  const state = createHookListenerState()
  const opened = copilotHook(state, { hook_event_name: 'UserPromptSubmit', prompt: 'run tests' })
  if (!opened) {
    throw new Error('expected UserPromptSubmit event')
  }
  const afterOpen = reduceHostTurnEnd(undefined, opened, 1000, true)

  const recoverable = copilotHook(state, errorOccurred(true))
  if (!recoverable) {
    throw new Error('expected recoverable ErrorOccurred event')
  }
  const afterRecoverable = reduceHostTurnEnd(
    { ...opened, hostTurn: afterOpen.hostTurn },
    recoverable,
    1500,
    true
  )
  expect(afterRecoverable.turnEndedAt).toBeUndefined()
  expect(afterRecoverable.turnEndDisposition).toBeUndefined()

  const fatal = copilotHook(state, { ...errorOccurred(false), hook_event_name: 'errorOccurred' })
  if (!fatal) {
    throw new Error('expected fatal errorOccurred event')
  }
  const afterFatal = reduceHostTurnEnd(
    { ...recoverable, hostTurn: afterRecoverable.hostTurn },
    fatal,
    2000,
    true
  )
  expect(afterFatal).toMatchObject({
    turnEndedAt: 2000,
    turnEndDisposition: 'identified'
  })

  admitLegacyAgentStatus(state, 'main-status-update', fatal, {
    kind: 'current-producer',
    servingReadiness: { servingReady: true }
  })
  const sessionEnd = copilotHook(state, { hook_event_name: 'SessionEnd', reason: 'error' })
  if (!sessionEnd) {
    throw new Error('expected SessionEnd event')
  }
  expect(
    reduceHostTurnEnd(
      {
        ...fatal,
        turnEndedAt: afterFatal.turnEndedAt,
        turnEndDisposition: afterFatal.turnEndDisposition,
        hostTurn: afterFatal.hostTurn
      },
      sessionEnd,
      3000,
      true
    )
  ).toMatchObject({
    turnEndedAt: 2000,
    turnEndDisposition: 'identified'
  })
})
