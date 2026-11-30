import { expect, it } from 'vitest'
import { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'
import type { AgentPromptTurnStartEvidence } from './agent-prompt-submission-verification'

const PTY = 'pty'
const hook = (workingStartedAt: number): AgentPromptTurnStartEvidence => ({
  kind: 'hook',
  workingStartedAt
})
const request = (
  requestId: string,
  baselineExplicitWorkingStartedAt: number | null,
  baselineIdle = false
) => ({
  generation: 1,
  requestId,
  baselineWorkingSequence: 0,
  baselineExplicitWorkingStartedAt,
  baselineIdle
})

it('settles a stalled request with the turn it owns instead of blocking the pane', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('old', 100))
  correlation.register(PTY, request('brief', 100))
  expect(correlation.acceptTurnStart(PTY, 1, 'brief', 0, 100, hook(200))).toBe(false)
  expect(correlation.acceptTurnStart(PTY, 1, 'brief', 0, 100, hook(300))).toBe(true)
})

it('keeps an older queued prompt turn for its own live observer', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('old', 100))
  correlation.register(PTY, request('brief', 100))
  expect(correlation.acceptTurnStart(PTY, 1, 'brief', 0, 100, hook(200))).toBe(false)
  expect(correlation.acceptTurnStart(PTY, 1, 'brief', 0, 100, hook(200))).toBe(false)
  expect(correlation.acceptTurnStart(PTY, 1, 'old', 0, 100, hook(200))).toBe(true)
})

it('settles a stalled request with the turn a later request was already working on', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('launch', null))
  correlation.register(PTY, request('brief', 1_000))
  expect(correlation.acceptTurnStart(PTY, 1, 'brief', 0, 1_000, hook(2_000))).toBe(true)
  expect(correlation.acceptTurnStart(PTY, 1, 'launch', 0, null, hook(1_000))).toBe(true)
})

it('drops stalled requests once a later Enter met a reported idle agent', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('launch', null))
  correlation.register(PTY, request('brief', null, true))
  expect(correlation.acceptTurnStart(PTY, 1, 'brief', 0, null, hook(2_000))).toBe(true)
})

it('keeps an older request queued while the agent state was unknown at the later Enter', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('launch', null))
  correlation.register(PTY, request('brief', null))
  expect(correlation.acceptTurnStart(PTY, 1, 'brief', 0, null, hook(2_000))).toBe(false)
})
