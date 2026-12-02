import { expect, it } from 'vitest'
import { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'
import type { AgentPromptTurnStartEvidence } from './agent-prompt-submission-verification'

const PTY = 'pty'
const hook = (workingStartedAt: number): AgentPromptTurnStartEvidence => ({
  kind: 'hook',
  workingStartedAt
})
const lifecycle = (
  workingSequence: number,
  hookWorkingStartedAt: number | null = null
): AgentPromptTurnStartEvidence => ({
  kind: 'lifecycle',
  workingSequence,
  hookWorkingStartedAt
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
  expect(correlation.acceptTurnStart(PTY, 1, 'brief', 0, null, lifecycle(1))).toBe(false)
  expect(correlation.acceptTurnStart(PTY, 1, 'old', 0, null, lifecycle(1))).toBe(true)
  expect(correlation.acceptTurnStart(PTY, 1, 'brief', 0, null, lifecycle(2))).toBe(true)
})

it('settles one request per turn across hook and lifecycle evidence', () => {
  // The hook row lands first: the turn's working sequence is not the next request's.
  const hookFirst = new AgentPromptRequestCorrelation()
  hookFirst.register(PTY, request('a', null))
  hookFirst.register(PTY, request('b', null))
  hookFirst.settleHookTurnStart(PTY, 200)
  expect(hookFirst.acceptTurnStart(PTY, 1, 'b', 0, null, lifecycle(1, 200))).toBe(false)
  expect(hookFirst.acceptTurnStart(PTY, 1, 'a', 0, null, lifecycle(1, 200))).toBe(true)
  hookFirst.settleHookTurnStart(PTY, 300)
  expect(hookFirst.acceptTurnStart(PTY, 1, 'b', 0, null, lifecycle(2, 300))).toBe(true)

  // The working sequence lands first: the turn's hook start is not the next request's.
  const sequenceFirst = new AgentPromptRequestCorrelation()
  sequenceFirst.register(PTY, request('a', null))
  sequenceFirst.register(PTY, request('b', null))
  expect(sequenceFirst.acceptTurnStart(PTY, 1, 'a', 0, null, lifecycle(1))).toBe(true)
  sequenceFirst.settleHookTurnStart(PTY, 200)
  expect(sequenceFirst.acceptTurnStart(PTY, 1, 'b', 0, null, hook(200))).toBe(false)
  sequenceFirst.settleHookTurnStart(PTY, 300)
  expect(sequenceFirst.acceptTurnStart(PTY, 1, 'b', 0, null, hook(300))).toBe(true)
})

it('reserves no working sequence for a turn that opened without one', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('a', null))
  correlation.register(PTY, request('b', null))
  // The agent is already working when a's turn begins, so the rows alone report it.
  correlation.settleHookTurnStart(PTY, 200)
  expect(correlation.acceptTurnStart(PTY, 1, 'a', 0, null, hook(200))).toBe(true)
  // The rows go idle with no working edge produced; b's turn then opens its own.
  correlation.settleHookTurnEnd(PTY, 1, 0)
  expect(correlation.acceptTurnStart(PTY, 1, 'b', 0, null, lifecycle(1))).toBe(true)
})

it('keeps a late working edge for the hook-settled turn that produced it', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('a', null))
  correlation.register(PTY, request('b', null))
  correlation.settleHookTurnStart(PTY, 200)
  expect(correlation.acceptTurnStart(PTY, 1, 'a', 0, null, hook(200))).toBe(true)
  // a's working edge lands after its hook row, and the row is idle again before b polls.
  correlation.settleHookTurnEnd(PTY, 1, 1)
  expect(correlation.acceptTurnStart(PTY, 1, 'b', 0, null, lifecycle(1))).toBe(false)
  correlation.settleHookTurnStart(PTY, 300)
  expect(correlation.acceptTurnStart(PTY, 1, 'b', 0, null, hook(300))).toBe(true)
})

it('keeps a hook-settled turn its working edge when no row notification reports the turn ended', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('a', null))
  correlation.register(PTY, request('b', null))
  // a's own observer reads its hook row; a runtime without the row subscription reports no turn end.
  expect(correlation.acceptTurnStart(PTY, 1, 'a', 0, null, hook(200))).toBe(true)
  // a's working edge lands after its hook row, and the row is idle again before b polls.
  expect(correlation.acceptTurnStart(PTY, 1, 'b', 0, null, lifecycle(1))).toBe(false)
  correlation.settleHookTurnStart(PTY, 300)
  expect(correlation.acceptTurnStart(PTY, 1, 'b', 0, null, hook(300))).toBe(true)
})

it('reserves nothing for a hook turn once its rows showed it end without an edge', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('a', null))
  correlation.register(PTY, request('b', null))
  correlation.settleHookTurnStart(PTY, 200)
  expect(correlation.acceptTurnStart(PTY, 1, 'a', 0, null, hook(200))).toBe(true)
  // a's turn ends with no working edge; b's turn then opens its own, and another idle row lands before b polls.
  correlation.settleHookTurnEnd(PTY, 1, 0)
  correlation.settleHookTurnEnd(PTY, 1, 1)
  expect(correlation.acceptTurnStart(PTY, 1, 'b', 0, null, lifecycle(1))).toBe(true)
})

it('keeps an edge seen under its row for a turn that ended without one', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('a', null))
  correlation.register(PTY, request('b', null))
  correlation.settleHookTurnStart(PTY, 200)
  expect(correlation.acceptTurnStart(PTY, 1, 'a', 0, null, hook(200))).toBe(true)
  // A row shows the turn ended before its edge; the turn's row is what the pane shows when the edge is seen.
  correlation.settleHookTurnEnd(PTY, 1, 0)
  expect(correlation.acceptTurnStart(PTY, 1, 'b', 0, null, lifecycle(1, 200))).toBe(false)
})

it('keeps a request a later turn settled, however many turns follow', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('old', null))
  // Its observer gave up before the turn began, so the request stays registered.
  correlation.settleHookTurnStart(PTY, 100)
  for (let turn = 0; turn < 1_100; turn += 1) {
    const requestId = `turn-${turn}`
    correlation.register(PTY, request(requestId, null))
    correlation.acceptTurnStart(PTY, 1, requestId, 0, null, hook(1_000 + turn))
  }
  correlation.register(PTY, request('next', null))
  correlation.settleHookTurnStart(PTY, 9_000)
  expect(correlation.acceptTurnStart(PTY, 1, 'next', 0, null, hook(9_000))).toBe(true)
})
