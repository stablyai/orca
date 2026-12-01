import { expect, it } from 'vitest'
import { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'
import type { AgentPromptTurnStartEvidence } from './agent-prompt-submission-verification'

const PTY = 'pty'
const hook = (workingStartedAt: number): AgentPromptTurnStartEvidence => ({
  kind: 'hook',
  workingStartedAt
})
const request = (requestId: string, baselineExplicitWorkingStartedAt: number | null) => ({
  generation: 1,
  requestId,
  baselineWorkingSequence: 0,
  baselineExplicitWorkingStartedAt
})

it('settles a stalled request with the turn it owns instead of blocking the pane', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('old', null))
  // The launch turn begins after its own observer gave up.
  correlation.settleHookTurnStart(PTY, 200)
  correlation.register(PTY, request('brief', 200))
  correlation.settleHookTurnStart(PTY, 300)
  expect(correlation.acceptTurnStart(PTY, 1, 'brief', 0, 200, hook(300))).toBe(true)
  expect(correlation.acceptTurnStart(PTY, 1, 'old', 0, null, hook(200))).toBe(true)
})

it('keeps an older queued prompt turn for its own live observer', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('old', null))
  correlation.register(PTY, request('brief', null))
  expect(correlation.acceptTurnStart(PTY, 1, 'brief', 0, null, hook(200))).toBe(false)
  expect(correlation.acceptTurnStart(PTY, 1, 'old', 0, null, hook(200))).toBe(true)
  expect(correlation.acceptTurnStart(PTY, 1, 'brief', 0, null, hook(300))).toBe(true)
})

it('settles one request per turn start, however often the rows repeat it', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('old', null))
  correlation.register(PTY, request('brief', null))
  correlation.settleHookTurnStart(PTY, 200)
  correlation.settleHookTurnStart(PTY, 200)
  expect(correlation.acceptTurnStart(PTY, 1, 'brief', 0, null, hook(200))).toBe(false)
  expect(correlation.acceptTurnStart(PTY, 1, 'old', 0, null, hook(200))).toBe(true)
})

it('does not hand a later Enter the turn that was already running', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('brief', 200))
  correlation.register(PTY, request('followup', 200))
  correlation.settleHookTurnStart(PTY, 200)
  expect(correlation.acceptTurnStart(PTY, 1, 'brief', 0, 200, hook(200))).toBe(false)
  correlation.settleHookTurnStart(PTY, 300)
  expect(correlation.acceptTurnStart(PTY, 1, 'brief', 0, 200, hook(300))).toBe(true)
  expect(correlation.acceptTurnStart(PTY, 1, 'followup', 0, 200, hook(300))).toBe(false)
})

it('leaves lifecycle turn allocation to the working sequence', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('old', null))
  correlation.register(PTY, request('brief', null))
  const lifecycle = (workingSequence: number): AgentPromptTurnStartEvidence => ({
    kind: 'lifecycle',
    workingSequence
  })
  expect(correlation.acceptTurnStart(PTY, 1, 'brief', 0, null, lifecycle(1))).toBe(false)
  expect(correlation.acceptTurnStart(PTY, 1, 'old', 0, null, lifecycle(1))).toBe(true)
  expect(correlation.acceptTurnStart(PTY, 1, 'brief', 0, null, lifecycle(2))).toBe(true)
})
