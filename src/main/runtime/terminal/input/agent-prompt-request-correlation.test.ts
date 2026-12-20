import { expect, it } from 'vitest'
import { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'

it('reserves a named Codex turn for its brief even if an older request polls first', () => {
  const requests = new AgentPromptRequestCorrelation()
  const baseline = {
    generation: 1,
    baselineWorkingSequence: 0,
    baselineExplicitWorkingStartedAt: null
  }
  requests.register('pty', { ...baseline, requestId: 'stalled' })
  requests.register('pty', {
    ...baseline,
    requestId: 'worker',
    codexBrief: { dispatchId: 'ctx_worker', enteredAt: 10 }
  })
  const hook = {
    kind: 'hook',
    workingStartedAt: 12,
    codexBrief: { dispatchId: 'ctx_worker', startedAt: 11 }
  } as const
  const title = { kind: 'lifecycle', workingSequence: 1, hook } as const

  expect(requests.acceptTurnStart('pty', 1, 'stalled', 0, null, hook)).toBe(false)
  expect(requests.acceptTurnStart('pty', 1, 'worker', 0, null, hook)).toBe(true)
  expect(requests.acceptTurnStart('pty', 1, 'stalled', 0, null, hook)).toBe(false)
  expect(requests.acceptTurnStart('pty', 1, 'stalled', 0, null, title)).toBe(false)
})
