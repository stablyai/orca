import { expect, it } from 'vitest'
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
