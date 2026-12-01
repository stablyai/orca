import { expect, it } from 'vitest'
import { terminalLaunchPublicFacts } from './terminal-launch-result'

type SpawnResult = Parameters<typeof terminalLaunchPublicFacts>[0]

const completed = (result: Omit<SpawnResult, 'id' | 'programCompleted'>) =>
  terminalLaunchPublicFacts({ id: 'pty-1', programCompleted: true, ...result }, false, null)
    .completedProgram

it('projects an early program exit by its cause, never coalescing an unvouched code to success', () => {
  const unavailable = { kind: 'unknown', reason: 'host_status_unavailable' } as const
  expect(completed({ exitCode: 0, exitCause: unavailable })).toEqual({
    exitCode: null,
    exitCause: unavailable
  })
  expect(completed({ exitCode: 0 })).toEqual({
    exitCode: null,
    exitCause: { kind: 'unknown', reason: 'cause_unreported' }
  })
  expect(completed({ exitCode: 7, exitCause: { kind: 'exited', exitCode: 7 } })).toEqual({
    exitCode: 7,
    exitCause: { kind: 'exited', exitCode: 7 }
  })
  expect(completed({ exitCode: 0, exitCause: { kind: 'exited', exitCode: 0 } })).toEqual({
    exitCode: 0,
    exitCause: { kind: 'exited', exitCode: 0 }
  })
})
