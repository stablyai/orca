import { expect, it } from 'vitest'
import { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'

it('settles each turn start for the oldest waiting prompt, once, until the process ends', () => {
  const correlation = new AgentPromptRequestCorrelation()
  const register = (requestId: string, startedAt: number | null): void =>
    correlation.register('pty', {
      generation: 1,
      requestId,
      baselineWorkingSequence: 0,
      baselineExplicitWorkingStartedAt: startedAt
    })
  const acceptHook = (requestId: string, baseline: number | null, at: number): boolean =>
    correlation.acceptTurnStart('pty', 1, requestId, 0, baseline, {
      kind: 'hook',
      workingStartedAt: at
    })
  const acceptLifecycle = (requestId: string, baseline: number | null, seq: number): boolean =>
    correlation.acceptTurnStart('pty', 1, requestId, 0, baseline, {
      kind: 'lifecycle',
      workingSequence: seq
    })

  // A turn no prompt was waiting for settles nothing later.
  correlation.settleHookTurnStart('pty', 1, 500)
  register('stalled', null)
  register('next', null)
  correlation.settleHookTurnStart('pty', 1, 1_000)
  correlation.settleHookTurnStart('pty', 1, 1_000)
  expect(acceptHook('next', null, 1_000)).toBe(false)
  // The same turn's title edge still belongs to the older prompt.
  expect(acceptLifecycle('next', null, 1)).toBe(false)
  expect(acceptHook('next', null, 2_000)).toBe(true)

  register('after-exit', 2_000)
  correlation.clearForPty('pty')
  correlation.settleHookTurnStart('pty', 1, 3_000)
  expect(correlation.hasRequests('pty')).toBe(false)
  expect(acceptHook('after-exit', 2_000, 3_000)).toBe(false)

  // Past the bound, a stalled prompt leaves with its claim instead of taking a later turn.
  register('stalled', 0)
  correlation.settleHookTurnStart('pty', 1, 1)
  for (let turn = 2; turn <= 1_026; turn += 1) {
    register(`prompt-${turn}`, turn - 1)
    expect(acceptHook(`prompt-${turn}`, turn - 1, turn)).toBe(true)
  }
})
