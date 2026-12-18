import { expect, it } from 'vitest'
import { refuse } from '../../shared/agent-session/failures/agent-session-wire-refusals'
import { chatTookRunResult } from './bot-automation-sessions'

const refused = async (refusal: ReturnType<typeof refuse>) => ({
  sessionId: 'home',
  fingerprint: 'f',
  outcome: { kind: 'refused' as const, refusal }
})

it('a run result replayed after a rename counts as delivered only when the Chat took the earlier send', async () => {
  // As command admission refuses this run's result id when its text changed since it was sent.
  const reused = refuse(
    'agent_session_operation_conflict',
    { reason: 'operationIdReused' },
    'reused'
  )
  await expect(chatTookRunResult(refused(reused), 'id', async () => true)).resolves.toBeUndefined()
  await expect(chatTookRunResult(refused(reused), 'id', async () => false)).rejects.toThrow(
    'reused'
  )
  const starting = refuse(
    'agent_session_conflict',
    { reason: 'chatStarting' },
    'The chat is still starting.'
  )
  await expect(chatTookRunResult(refused(starting), 'id', async () => true)).rejects.toThrow(
    'The chat is still starting.'
  )
})
