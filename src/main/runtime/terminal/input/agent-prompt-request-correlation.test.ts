import { expect, it } from 'vitest'
import { submittedPromptDigest } from '../../../../shared/agent-hook-listener/submitted-prompt-digest'
import { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'

it('reserves one hook per queued prompt even when the earlier receipt is replayed last', () => {
  const correlation = new AgentPromptRequestCorrelation()
  for (const requestId of ['plain', 'watched']) {
    correlation.register('pty', {
      generation: 1,
      requestId,
      baselineWorkingSequence: 0,
      baselineExplicitWorkingStartedAt: null
    })
  }
  const observe = (requestId: string, workingStartedAt: number) =>
    correlation.acceptTurnStart('pty', 1, requestId, 0, null, { kind: 'hook', workingStartedAt })

  expect(observe('watched', 10)).toBe(false)
  expect(observe('watched', 10)).toBe(false)
  expect(observe('watched', 20)).toBe(true)
  expect(observe('plain', 20)).toBe(true)
})

it('does not let an earlier unresolved send claim a later prompt after it goes idle', () => {
  const correlation = new AgentPromptRequestCorrelation()
  const register = (requestId: string) =>
    correlation.register(
      'pty',
      {
        generation: 1,
        requestId,
        baselineWorkingSequence: 0,
        baselineExplicitWorkingStartedAt: null
      },
      requestId
    )
  const retry = (requestId: string) =>
    correlation.acceptTurnStart('pty', 1, requestId, 0, null, {
      kind: 'hook',
      workingStartedAt: 10,
      requirePromptMatch: true
    })
  register('unobserved')
  correlation.observeHookStart('pty', 1, 10, submittedPromptDigest('later'))
  register('later')

  expect(retry('unobserved')).toBe(false)
  expect(retry('later')).toBe(true)
})

it('reserves a matching live hook and its later working title for the same receipt', () => {
  const correlation = new AgentPromptRequestCorrelation()
  for (const requestId of ['missing', 'observed']) {
    correlation.register(
      'pty',
      {
        generation: 1,
        requestId,
        baselineWorkingSequence: 0,
        baselineExplicitWorkingStartedAt: null
      },
      requestId
    )
  }

  correlation.observeHookStart('pty', 1, 10, submittedPromptDigest('observed'))
  expect(
    correlation.acceptTurnStart('pty', 1, 'observed', 0, null, {
      kind: 'hook',
      workingStartedAt: 10
    })
  ).toBe(true)
  correlation.pairTitle('pty', 1, 1, 10)
  const retry = (workingSequence: number) =>
    correlation.acceptTurnStart('pty', 1, 'missing', 0, null, {
      kind: 'lifecycle',
      workingSequence
    })

  expect(retry(1)).toBe(false)
  expect(retry(2)).toBe(true)
})

it('lets a matching hook replace only the same pending request’s provisional start', () => {
  const correlation = new AgentPromptRequestCorrelation()
  for (const requestId of ['first', 'second']) {
    correlation.register(
      'pty',
      {
        requestId,
        generation: 1,
        baselineWorkingSequence: 0,
        baselineExplicitWorkingStartedAt: null
      },
      requestId
    )
  }
  correlation.observeHookStart('pty', 1, 10, submittedPromptDigest('unrelated'))
  correlation.observeHookStart('pty', 1, 20, submittedPromptDigest('first'))

  const hook = { kind: 'hook', workingStartedAt: 20 } as const
  expect(correlation.acceptTurnStart('pty', 1, 'second', 0, null, hook)).toBe(false)
  expect(
    correlation.acceptTurnStart('pty', 1, 'first', 0, null, { ...hook, requirePromptMatch: true })
  ).toBe(true)
})
