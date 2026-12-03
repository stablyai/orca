import { afterEach, expect, it, vi } from 'vitest'
import { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'
import {
  verifyAgentPromptSubmission,
  type AgentPromptActivity,
  type AgentPromptTurnStartEvidence
} from './agent-prompt-submission-verification'

const PTY = 'pty'
afterEach(() => vi.useRealTimers())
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
  // a's working edge lands after its hook row; b polls with its own row showing, then with the row idle.
  expect(correlation.acceptTurnStart(PTY, 1, 'b', 0, null, lifecycle(1, 300))).toBe(false)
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

it('leaves a later request its own edge once its Enter found no turn', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('a', null))
  correlation.settleHookTurnStart(PTY, 200)
  expect(correlation.acceptTurnStart(PTY, 1, 'a', 0, null, hook(200))).toBe(true)
  // a's turn ends with no end notification; b's Enter then finds the rows idle, so no edge after it opens a's turn.
  correlation.register(PTY, { ...request('b', null), baselineWorkingSequence: 1 })
  expect(correlation.acceptTurnStart(PTY, 1, 'b', 1, null, lifecycle(2))).toBe(true)
})

it('keeps a request queued under a hook-settled turn waiting for that turn', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('a', null))
  correlation.settleHookTurnStart(PTY, 200)
  expect(correlation.acceptTurnStart(PTY, 1, 'a', 0, null, hook(200))).toBe(true)
  // b's Enter lands while a's row shows the turn; a's edge then lands after its row is idle.
  correlation.register(PTY, request('b', 200))
  expect(correlation.acceptTurnStart(PTY, 1, 'b', 0, 200, lifecycle(1))).toBe(false)
  correlation.settleHookTurnStart(PTY, 300)
  expect(correlation.acceptTurnStart(PTY, 1, 'b', 0, 200, hook(300))).toBe(true)
})

it('allocates nothing else on the edge a queued request leaves to the hook-settled turn', () => {
  const correlation = new AgentPromptRequestCorrelation()
  correlation.register(PTY, request('a', null))
  correlation.register(PTY, request('b', null))
  correlation.register(PTY, request('c', null))
  correlation.settleHookTurnStart(PTY, 200)
  expect(correlation.acceptTurnStart(PTY, 1, 'a', 0, null, hook(200))).toBe(true)
  // a's edge and b's own edge both land before b polls.
  expect(correlation.acceptTurnStart(PTY, 1, 'b', 0, null, lifecycle(2))).toBe(false)
  expect(correlation.acceptTurnStart(PTY, 1, 'c', 0, null, lifecycle(2))).toBe(false)
})

/** The real verifier over the observations a pane shows poll by poll; no row reports a turn start or an end. */
async function verifiedThroughPolls(
  correlation: AgentPromptRequestCorrelation,
  requestId: string,
  observations: Partial<AgentPromptActivity>[]
): Promise<string> {
  vi.useFakeTimers()
  const activity: AgentPromptActivity = {
    generation: 1,
    permissionSequence: 0,
    workingSequence: 0,
    explicitWorkingStartedAt: null,
    outputSequence: 0,
    status: 'idle'
  }
  let poll = 0
  const outcome = verifyAgentPromptSubmission({
    baseline: { ...activity },
    readActivity: () => {
      Object.assign(activity, observations[Math.min(poll, observations.length - 1)])
      poll += 1
      return activity
    },
    acceptTurnStart: (evidence) =>
      correlation.acceptTurnStart(PTY, 1, requestId, 0, null, evidence),
    allowOutputEvidence: false,
    timeoutMs: 200
  }).then(
    () => 'settled',
    (error: Error) => error.message
  )
  await vi.advanceTimersByTimeAsync(250)
  return outcome
}

it('settles a later request by its own hook start where no row reports a turn end', async () => {
  // b's first poll sees its own hook row, or sees the idle row first and its hook row at the next poll.
  const orders: Partial<AgentPromptActivity>[][] = [
    [{ workingSequence: 1, explicitWorkingStartedAt: 300 }],
    [{ workingSequence: 1 }, { workingSequence: 1, explicitWorkingStartedAt: 300 }]
  ]
  for (const bSees of orders) {
    const correlation = new AgentPromptRequestCorrelation()
    correlation.register(PTY, request('a', null))
    correlation.register(PTY, request('b', null))
    correlation.register(PTY, request('c', null))
    expect(await verifiedThroughPolls(correlation, 'a', [{ explicitWorkingStartedAt: 200 }])).toBe(
      'settled'
    )
    // a's working edge lands after its hook row and the row is idle again; b's turn then opens no edge of its own.
    expect(await verifiedThroughPolls(correlation, 'b', bSees)).toBe('settled')
    // b took its own hook start, not a's working edge: c, queued behind b, gets neither.
    expect(correlation.acceptTurnStart(PTY, 1, 'c', 0, null, lifecycle(1, 300))).toBe(false)
    expect(correlation.acceptTurnStart(PTY, 1, 'c', 0, null, hook(300))).toBe(false)
  }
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
