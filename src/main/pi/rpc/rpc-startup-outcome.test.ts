import { expect, it } from 'vitest'
import { JsonlRpcAgentExitError } from '../../jsonl-rpc/agent-connection'
import { JsonlRpcStreamClosedError } from '../../jsonl-rpc/peer'
import { readAgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { AgentSessionFailureFactSchema } from '../../../shared/agent-session/failures/agent-session-failure-fact-schema'
import { piStartFailure } from './rpc-startup-outcome'

const crash = [
  'warning'.repeat(100),
  'TypeError: private input',
  String.raw`    at showRecap (C:\Users\private\.pi\agent\npm\node_modules\@example\pi-session-recap\index.ts:300:24)`,
  'Node.js v24.20.0'
].join('\r\n')

it('retains only the throwing Pi package across startup rejection and journal decoding', () => {
  for (const error of [new JsonlRpcAgentExitError('exit'), new JsonlRpcStreamClosedError()]) {
    const failure = piStartFailure(error, false, { stderrTail: () => crash })
    expect(failure.retry).toBe('never')
    expect(failure.fact).toEqual({
      kind: 'startFailed',
      failedPiExtension: '@example/pi-session-recap',
      startFinal: true
    })
    const decoded = readAgentSessionFailureFact(AgentSessionFailureFactSchema.parse(failure.fact))
    expect(decoded?.failedPiExtension).toBe('@example/pi-session-recap')
  }
})

it('attributes only a valid package in the throwing frame of the final Node error', () => {
  const failure = piStartFailure(new JsonlRpcStreamClosedError(), false, {
    stderrTail: () =>
      'Error: failed\n    at file:///home/user/.pi/agent/npm/node_modules/pi-recap/src/index.js:1:2\n\nNode.js v24.20.0\n'
  })
  expect(failure.fact.failedPiExtension).toBe('pi-recap')

  const error = new JsonlRpcAgentExitError('exit')
  for (const tail of [
    crash.split('Node.js')[0],
    crash.replace('Node.js', 'Error: unrelated\n    at main (/app/core.js:1:1)\nNode.js'),
    crash.replace('    at showRecap', '    at main (/app/core.js:1:1)\n    at showRecap'),
    crash.replace('@example', '@private data'),
    crash.replace('index.ts', 'node_modules/dependency/index.ts'),
    crash.replace('pi-session-recap', `pi-${'x'.repeat(129)}`)
  ]) {
    const generic = piStartFailure(error, false, { stderrTail: () => tail })
    expect(generic.fact).toEqual({ kind: 'providerStartFailed' })
    expect(generic.retry).toBe('safe')
  }
})
