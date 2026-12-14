import { expect, it } from 'vitest'
import { refuse } from '../../shared/agent-session/failures/agent-session-wire-refusals'
import { chatTookRunResult } from './bot-automation-sessions'

const refused = (refusal: ReturnType<typeof refuse>) => ({
  sessionId: 'home',
  fingerprint: 'f',
  outcome: { kind: 'refused' as const, refusal }
})

it('a run result replayed after a rename finds it already in the Chat; other refusals still fail', () => {
  // As command admission refuses this run's result id when its text changed since it was sent.
  const reused = refuse(
    'agent_session_operation_conflict',
    { reason: 'operationIdReused' },
    'reused'
  )
  expect(() => chatTookRunResult(refused(reused))).not.toThrow()
  const starting = refuse(
    'agent_session_conflict',
    { reason: 'chatStarting' },
    'The chat is still starting.'
  )
  expect(() => chatTookRunResult(refused(starting))).toThrow('The chat is still starting.')
})
