import { afterEach, beforeEach, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { usageLimitContinueMutation } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue-message'
import {
  NOW,
  RESETS_AT,
  SESSION_ID,
  THREAD
} from './external-conversation-report-continuation.test-fixture'
import { createReportContinuationRig } from './external-conversation-report-continuation-rig.test-fixture'

// A usage-limit cut report turn's continuation carries the thread's report claim. One the pause
// refuses ran no turn: it puts no failure on any turn end and ends nothing, as a paused send never
// does. One that runs and hits the limit again ends as any report continuation does.
const PAUSED = agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
  selection: { which: 'model', model: 'Gemini 4 Neon' }
})

let rig: ReturnType<typeof createReportContinuationRig> | null = null
beforeEach(() => {
  rig = createReportContinuationRig()
})
afterEach(() => {
  rig?.cleanup()
  rig = null
})

const usageLimitPausedEnd = expect.objectContaining({
  kind: 'turn-ended',
  stopReason: 'failure',
  stateOnly: true,
  resumes: true,
  failure: expect.objectContaining({ category: 'usage_limit' })
})

/** A report turn cut by the usage limit, then its continuation, which claims the thread's report. */
async function cutReportContinuation() {
  const r = rig!
  const opener = r.admitMessage('msg-worker-done', r.buildRealWorkerDoneBody())
  expect(r.startTurn(opener, NOW)).toBe(true)
  await r.endTurn({
    turnItemId: 'item:turn-1',
    opener,
    outcome: 'failure',
    at: NOW + 1_000,
    assistantText: 'Partial step text before the cut.',
    usageLimit: true
  })
  expect(r.postedThreadReplies().turnEndedEvents).toEqual([usageLimitPausedEnd])
  const continuation = await usageLimitContinueMutation({
    sessionId: SESSION_ID,
    cut: { turnItemId: 'item:turn-1', resetsAt: RESETS_AT },
    at: RESETS_AT + 1_000,
    expectedRuntimeFence: 1
  })
  expect(continuation.body.connectorClaim?.reportConversation).toEqual(THREAD)
  return r.admitMessage(continuation.envelope.clientOperationId, continuation.body)
}

it('a report continuation the pause refuses puts no failure on any turn end', async () => {
  const r = rig!
  const continuation = await cutReportContinuation()
  await r.endTurn({
    turnItemId: 'item:refused',
    opener: continuation,
    outcome: 'failure',
    at: RESETS_AT + 2_000,
    refusedBy: PAUSED
  })
  // Only the cut turn's own paused end: nothing for the send that never ran.
  expect(r.postedThreadReplies().turnEndedEvents).toEqual([usageLimitPausedEnd])
})

it('a report continuation that runs and hits the limit still ends as before', async () => {
  const r = rig!
  const continuation = await cutReportContinuation()
  expect(r.startTurn(continuation, RESETS_AT + 2_000)).toBe(true)
  await r.endTurn({
    turnItemId: 'item:turn-2',
    opener: continuation,
    outcome: 'failure',
    at: RESETS_AT + 3_000,
    assistantText: 'Partial step text before the second cut.',
    usageLimit: true
  })
  expect(r.postedThreadReplies().turnEndedEvents).toEqual([
    usageLimitPausedEnd,
    usageLimitPausedEnd
  ])
})

it('a worker report the pause refuses puts no failure on any turn end', async () => {
  const r = rig!
  const report = r.admitMessage('msg-worker-done', r.buildRealWorkerDoneBody())
  await r.endTurn({
    turnItemId: 'item:refused',
    opener: report,
    outcome: 'failure',
    at: NOW + 1_000,
    refusedBy: PAUSED
  })
  expect(r.postedThreadReplies().turnEndedEvents).toEqual([])
})
