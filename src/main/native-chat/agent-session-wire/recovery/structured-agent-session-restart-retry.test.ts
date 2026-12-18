import { refusedBy } from './structured-agent-session-continuation-verdict'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { expect, it } from 'vitest'
import { createRestartHarness } from './structured-agent-session-restart-harness.test-fixture'

it('keeps the newer teardown without publishing a superseded failure', async () => {
  const id = 'chat-worker'
  const { capsule, byId } = await createRestartHarness({
    sessions: [{ sessionId: id, behavior: 'accept' }],
    answerWaitMs: 500
  })
  const marker = byId.get(id)!.marker
  const now = marker.recordedAt + 100
  const replacement = { ...marker, teardownId: 'next', recordedAt: now }
  await capsule.beginResume([id], 'first', now)
  await capsule.record([replacement], now)
  const filed = await capsule.failResume(
    'first',
    [
      {
        sessionId: id,
        failedAt: now,
        outcome: 'refused',
        reason: 'offline',
        latestPrompt: '',
        latestUserItemId: null
      }
    ],
    now
  )
  expect(await capsule.list(now)).toEqual([replacement])
  expect(await capsule.listFailed(now)).toEqual([])
  expect(filed.size).toBe(0)
})

it('leaves an outdated CLI for the person to update', () => {
  const rejection = agentSessionFailureFact('startFailed', {
    refusal: {
      code: 'agent_session_operation_invalid',
      details: {
        reason: 'attachFailed',
        agentInstallation: { agent: 'claude', installedVersion: '1.0.0', minimumVersion: '2.0.0' }
      }
    }
  })
  expect(
    refusedBy('chat', { dispatchState: 'rejected', handoverRecorded: true, rejection })
      .transientStart
  ).toBeUndefined()
})

it('leaves invalid launch arguments for manual correction', () => {
  const rejection = agentSessionFailureFact('restartFailed', {
    argumentProblem: { agent: 'Claude', option: '--model', problem: 'missingValue' }
  })
  expect(
    refusedBy('chat', { dispatchState: 'rejected', handoverRecorded: true, rejection })
      .transientStart
  ).toBeUndefined()
})
