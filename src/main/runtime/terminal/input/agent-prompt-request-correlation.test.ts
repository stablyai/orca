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
      workingSequence: 0,
      workingStartedAt: at,
      restedAt: null
    })
  const acceptLifecycle = (requestId: string, baseline: number | null, seq: number): boolean =>
    correlation.acceptTurnStart('pty', 1, requestId, 0, baseline, {
      kind: 'lifecycle',
      workingSequence: seq,
      workingStartedAt: null,
      restedAt: null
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

it('credits an edge still due before a hook report can pass to the next prompt', () => {
  const correlation = new AgentPromptRequestCorrelation()
  const activity = {
    generation: 1,
    permissionSequence: 0,
    workingSequence: 0,
    explicitWorkingStartedAt: null,
    explicitRestedAt: null,
    outputSequence: 0,
    status: null
  }
  correlation.registerWatched('pty', 'first', activity, undefined)
  correlation.registerWatched('pty', 'second', activity, undefined)
  // The title edge settles the first prompt, so its turn's hook start is still to come.
  expect(
    correlation.acceptTurnStart('pty', 1, 'first', 0, null, {
      kind: 'lifecycle',
      workingSequence: 1,
      workingStartedAt: null,
      restedAt: null
    })
  ).toBe(true)

  const report = { ...activity, workingSequence: 1, explicitWorkingStartedAt: 1_000 }
  correlation.settleHookReport('pty', report)

  expect(
    correlation.acceptTurnStart('pty', 1, 'second', 0, null, {
      kind: 'hook',
      workingSequence: 1,
      workingStartedAt: 1_000,
      restedAt: null
    })
  ).toBe(false)
})

it('still reserves the title edge of a watched prompt that holds only its hook start', () => {
  const correlation = new AgentPromptRequestCorrelation()
  const activity = {
    generation: 1,
    permissionSequence: 0,
    workingSequence: 0,
    explicitWorkingStartedAt: null,
    explicitRestedAt: null,
    outputSequence: 0,
    status: null
  }
  correlation.registerWatched('pty', 'first', activity, undefined)
  const report = { ...activity, explicitWorkingStartedAt: 1_000 }
  correlation.settleHookReport('pty', report)

  expect(correlation.isEarlierPromptTurn('pty', activity, { ...report, workingSequence: 1 })).toBe(
    true
  )
})

it('does not reserve a duplicate hook edge when the accepted turn already owns its hook claim', () => {
  const correlation = new AgentPromptRequestCorrelation()
  const activity = {
    generation: 1,
    permissionSequence: 0,
    workingSequence: 0,
    explicitWorkingStartedAt: null,
    explicitRestedAt: null,
    outputSequence: 0,
    status: null
  }
  correlation.registerWatched('pty', 'first', activity, undefined)
  correlation.registerWatched('pty', 'second', activity, undefined)

  // First turn's hook arrives before its lifecycle edge is accepted.
  correlation.settleHookReport('pty', {
    ...activity,
    workingSequence: 1,
    explicitWorkingStartedAt: 1_000
  })

  expect(
    correlation.acceptTurnStart('pty', 1, 'first', 0, null, {
      kind: 'lifecycle',
      workingSequence: 1,
      workingStartedAt: 1_000,
      restedAt: null
    })
  ).toBe(true)

  // A subsequent hook-only turn for the second prompt must not be consumed by the first prompt.
  correlation.settleHookReport('pty', {
    ...activity,
    workingSequence: 1,
    explicitWorkingStartedAt: 2_000
  })

  expect(
    correlation.acceptTurnStart('pty', 1, 'second', 0, null, {
      kind: 'hook',
      workingSequence: 1,
      workingStartedAt: 2_000,
      restedAt: null
    })
  ).toBe(true)
})
