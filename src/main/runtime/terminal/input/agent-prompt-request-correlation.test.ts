import { expect, it } from 'vitest'
import { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'

const baseline = {
  generation: 1,
  baselineWorkingSequence: 0,
  baselineExplicitWorkingStartedAt: null
}
const worker = {
  ...baseline,
  requestId: 'worker',
  codexBrief: { dispatchId: 'ctx_worker', enteredAt: 9 }
}
const hook = {
  kind: 'hook',
  workingStartedAt: 12,
  codexBrief: { dispatchId: 'ctx_worker', startedAt: 11 }
} as const

function title(lifecycleStartedAt: number) {
  return {
    kind: 'lifecycle',
    workingSequence: 1,
    hook: { ...hook, codexBrief: { ...hook.codexBrief, lifecycleStartedAt } }
  } as const
}

it('reserves a named Codex turn for its brief even if an older request polls first', () => {
  const requests = new AgentPromptRequestCorrelation()
  requests.register('pty', { ...baseline, requestId: 'stalled' })
  requests.register('pty', worker)

  expect(requests.acceptTurnStart('pty', 1, 'stalled', 0, null, hook)).toBe(false)
  expect(requests.acceptTurnStart('pty', 1, 'worker', 0, null, hook)).toBe(true)
  expect(requests.acceptTurnStart('pty', 1, 'stalled', 0, null, hook)).toBe(false)
  expect(requests.acceptTurnStart('pty', 1, 'stalled', 0, null, title(12))).toBe(false)
})

it('credits a title between Enter and the named hook to the brief only', () => {
  const requests = new AgentPromptRequestCorrelation()
  requests.register('pty', { ...baseline, requestId: 'stalled' })
  requests.register('pty', worker)

  expect(requests.acceptTurnStart('pty', 1, 'stalled', 0, null, title(10))).toBe(false)
  expect(requests.acceptTurnStart('pty', 1, 'worker', 0, null, title(10))).toBe(true)
  expect(requests.acceptTurnStart('pty', 1, 'stalled', 0, null, title(10))).toBe(false)
})

it('leaves a later title available after an in-order Codex hook', () => {
  const requests = new AgentPromptRequestCorrelation()
  requests.register('pty', worker)
  requests.register('pty', { ...baseline, requestId: 'next' })

  expect(requests.acceptTurnStart('pty', 1, 'worker', 0, null, hook)).toBe(true)
  expect(requests.acceptTurnStart('pty', 1, 'next', 0, null, title(20))).toBe(true)
})
