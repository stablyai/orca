import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { continuationEnvelopeOf } from '../native-chat/agent-session-wire/recovery/structured-agent-session-restart-continuation-envelope'
import { usageLimitContinueMutation } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue-message'
import { isConversationReport } from './external-conversation-turn-opener'
import {
  LINK,
  NOW,
  REPLY_TEXT,
  RESETS_AT,
  RESTART_ACTIVITY,
  SESSION_ID,
  THREAD,
  WORKTREE_ID
} from './external-conversation-report-continuation.test-fixture'
import { createReportContinuationRig } from './external-conversation-report-continuation-rig.test-fixture'

const slackDelivery = (deliveryId: string, text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  origin: 'connector',
  connectorConversation: THREAD,
  connectorDelivery: { account: 'acct-1', conversation: THREAD, deliveryId },
  blocks: [{ type: 'text', text }]
})

const localMessage = (text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})

const currentTurnDispatchSource = (r: ReturnType<typeof createReportContinuationRig>) => {
  const fromConversation = r.seam().conversationTurn(r.chatHost, SESSION_ID)
  const answerDeliveryId = fromConversation
    ? r.seam().turnAnswerDeliveryId(r.chatHost, SESSION_ID)
    : undefined
  return {
    turnSource: fromConversation ? ('connector' as const) : null,
    answerDeliveryId: answerDeliveryId ?? null
  }
}

const markDeliveryPending = (r: ReturnType<typeof createReportContinuationRig>, text: string) =>
  r
    .seam()
    .adoptRun(
      THREAD,
      { worktreeId: WORKTREE_ID, sessionId: SESSION_ID, agent: 'antigravity', bot: LINK.bot },
      text
    )

describe('report turn answerDeliveryId attribution from Dispatch creator turn', () => {
  let rig: ReturnType<typeof createReportContinuationRig> | null = null

  beforeEach(() => {
    rig = createReportContinuationRig()
  })

  afterEach(() => {
    rig?.cleanup()
    rig = null
  })

  it('stamps teammate-then-owner asks to each worker’s own asker, even across a restart', async () => {
    const r = rig!

    // 1. Teammate asks in the thread and the bot starts Worker 1 while answering it.
    markDeliveryPending(r, 'teammate ask')
    const teammateOpener = r.admitMessage(
      'msg-teammate-ask',
      slackDelivery('d-teammate', 'Can you investigate issue A?')
    )
    expect(r.startTurn(teammateOpener, NOW)).toBe(true)
    const worker1Source = currentTurnDispatchSource(r)
    expect(worker1Source).toEqual({ turnSource: 'connector', answerDeliveryId: 'd-teammate' })
    await r.endTurn({
      turnItemId: 'item:turn-teammate',
      opener: teammateOpener,
      outcome: 'success',
      at: NOW + 1_000,
      assistantText: 'Starting a worker on issue A.'
    })

    // 2. Owner later asks in the same thread and the bot starts Worker 2 while answering it.
    markDeliveryPending(r, 'owner ask')
    const ownerOpener = r.admitMessage(
      'msg-owner-ask',
      slackDelivery('d-owner', 'Can you investigate issue B?')
    )
    expect(r.startTurn(ownerOpener, NOW + 2_000)).toBe(true)
    const worker2Source = currentTurnDispatchSource(r)
    expect(worker2Source).toEqual({ turnSource: 'connector', answerDeliveryId: 'd-owner' })
    await r.endTurn({
      turnItemId: 'item:turn-owner',
      opener: ownerOpener,
      outcome: 'success',
      at: NOW + 3_000,
      assistantText: 'Starting a worker on issue B.'
    })

    // 3. Process restarts before either worker finishes.
    r.simulateRestartAfterCut()

    // 4. Worker 1 finishes first: its report carries d-teammate, never the newer d-owner.
    const worker1Report = r.buildRealWorkerDoneBody({
      ...worker1Source,
      workerHandle: 'worker_teammate',
      subject: 'Issue A done'
    })
    expect(isConversationReport(worker1Report)).toBe(true)
    const reportOpener1 = r.admitMessage('msg-worker1-done', worker1Report)
    expect(r.startTurn(reportOpener1, NOW + 5_000)).toBe(true)

    // A chained worker started during Worker 1's report turn also inherits d-teammate.
    expect(currentTurnDispatchSource(r)).toEqual({
      turnSource: 'connector',
      answerDeliveryId: 'd-teammate'
    })

    await r.endTurn({
      turnItemId: 'item:turn-report-1',
      opener: reportOpener1,
      outcome: 'success',
      at: NOW + 6_000,
      assistantText: 'Issue A report ready.'
    })

    // 5. Worker 2 finishes next: its report carries d-owner.
    const worker2Report = r.buildRealWorkerDoneBody({
      ...worker2Source,
      workerHandle: 'worker_owner',
      subject: 'Issue B done'
    })
    const reportOpener2 = r.admitMessage('msg-worker2-done', worker2Report)
    expect(r.startTurn(reportOpener2, NOW + 7_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-report-2',
      opener: reportOpener2,
      outcome: 'success',
      at: NOW + 8_000,
      assistantText: 'Issue B report ready.'
    })

    const posted = r.postedThreadReplies().turnEndedEvents
    expect(posted).toEqual([
      expect.objectContaining({
        origin: 'delivery',
        answerDeliveryId: 'd-teammate',
        lastAssistantMessage: 'Issue A report ready.'
      }),
      expect.objectContaining({
        origin: 'delivery',
        answerDeliveryId: 'd-owner',
        lastAssistantMessage: 'Issue B report ready.'
      })
    ])
  })

  it('keeps answerDeliveryId across restart and usage-limit continuations of a report turn', async () => {
    const r = rig!
    const reportBody = r.buildRealWorkerDoneBody({
      turnSource: 'connector',
      answerDeliveryId: 'd-teammate'
    })
    const opener1 = r.admitMessage('msg-report-cut', reportBody)
    expect(r.startTurn(opener1, NOW)).toBe(true)

    // Cut 1: restart while running the report turn.
    r.simulateRestartAfterCut({
      turnItemId: 'item:turn-r1',
      turnId: 'provider-turn-r1',
      opener: opener1,
      at: NOW + 1_000
    })
    const afterRestart = await continuationEnvelopeOf(
      SESSION_ID,
      1,
      { activity: RESTART_ACTIVITY, work: { id: 'provider-turn-r1' } },
      'msg-after-restart'
    )
    expect(afterRestart.body.connectorClaim).toEqual({
      cutTurnId: 'provider-turn-r1',
      cutKind: 'restart',
      origin: [],
      reportConversation: THREAD,
      reportAnswerDeliveryId: 'd-teammate'
    })

    // Cut 2: usage limit during the resumed turn.
    const opener2 = r.admitMessage(afterRestart.envelope.clientOperationId, afterRestart.body)
    expect(r.startTurn(opener2, NOW + 2_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-r2',
      opener: opener2,
      outcome: 'failure',
      at: NOW + 3_000,
      usageLimit: true
    })
    const afterLimit = await usageLimitContinueMutation({
      sessionId: SESSION_ID,
      cut: { turnItemId: 'item:turn-r2', resetsAt: RESETS_AT },
      at: RESETS_AT + 1_000,
      expectedRuntimeFence: 1
    })
    expect(afterLimit.body.connectorClaim).toEqual({
      cutTurnId: 'item:turn-r2',
      cutKind: 'usage_limit',
      origin: [],
      reportConversation: THREAD,
      reportAnswerDeliveryId: 'd-teammate'
    })

    const opener3 = r.admitMessage(afterLimit.envelope.clientOperationId, afterLimit.body)
    expect(r.startTurn(opener3, RESETS_AT + 2_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-r3',
      opener: opener3,
      outcome: 'success',
      at: RESETS_AT + 3_000,
      assistantText: REPLY_TEXT
    })

    expect(r.postedThreadReplies().turnEndedEvents.at(-1)).toEqual(
      expect.objectContaining({
        origin: 'delivery',
        answerDeliveryId: 'd-teammate',
        lastAssistantMessage: REPLY_TEXT
      })
    )
  })

  it('leaves a worker started outside any Slack ask without a delivery id and keeps its report in Orca', async () => {
    const r = rig!
    const localOpener = r.admitMessage('msg-local-turn', localMessage('Run a local check'))
    expect(r.startTurn(localOpener, NOW)).toBe(false)
    const source = currentTurnDispatchSource(r)
    expect(source).toEqual({ turnSource: null, answerDeliveryId: null })

    const localReport = r.buildRealWorkerDoneBody(source)
    expect(isConversationReport(localReport)).toBe(false)
    const reportOpener = r.admitMessage('msg-local-worker-done', localReport)
    expect(r.startTurn(reportOpener, NOW + 2_000)).toBe(false)
    await r.endTurn({
      turnItemId: 'item:turn-local-report',
      opener: reportOpener,
      outcome: 'success',
      at: NOW + 3_000,
      assistantText: 'Local report stays in Orca.'
    })

    expect(r.postedThreadReplies().turnEndedEvents).toEqual([])
  })

  it('omits answerDeliveryId when a connector-started Dispatch has no recorded delivery id', async () => {
    const r = rig!
    const reportBody = r.buildRealWorkerDoneBody({ turnSource: 'connector' })
    const opener = r.admitMessage('msg-legacy-report', reportBody)
    expect(r.startTurn(opener, NOW)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-legacy-report',
      opener,
      outcome: 'success',
      at: NOW + 1_000,
      assistantText: REPLY_TEXT
    })

    const posted = r.postedThreadReplies().turnEndedEvents
    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({ origin: 'delivery', lastAssistantMessage: REPLY_TEXT })
    expect(posted[0]).not.toHaveProperty('answerDeliveryId')
  })

  it('fails closed and omits answerDeliveryId when another message steered into the report turn', async () => {
    const r = rig!
    const reportBody = r.buildRealWorkerDoneBody({
      turnSource: 'connector',
      answerDeliveryId: 'd-teammate'
    })
    const opener = r.admitMessage('msg-steered-report', reportBody)
    r.admitMessage('msg-steer-other', slackDelivery('d-owner', 'Wait, check something else too'), {
      answeredInTurn: { turnItemId: 'item:turn-steered', via: 'steer' }
    })
    expect(r.startTurn(opener, NOW)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-steered',
      opener,
      outcome: 'success',
      at: NOW + 1_000,
      assistantText: REPLY_TEXT
    })

    const posted = r.postedThreadReplies().turnEndedEvents
    expect(posted).toHaveLength(1)
    expect(posted[0]).not.toHaveProperty('answerDeliveryId')
  })

  it('keeps suppression across a usage-limit continuation when a local steer was accepted before the cut', async () => {
    const r = rig!
    const reportBody = r.buildRealWorkerDoneBody({
      turnSource: 'connector',
      answerDeliveryId: 'd-teammate'
    })
    const opener1 = r.admitMessage('msg-steered-cut-report', reportBody)
    r.admitMessage('msg-local-steer-before-cut', localMessage('Also mention the rollout note'), {
      answeredInTurn: { turnItemId: 'item:turn-steered-cut', via: 'steer' }
    })
    expect(r.startTurn(opener1, NOW)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-steered-cut',
      opener: opener1,
      outcome: 'failure',
      at: NOW + 1_000,
      usageLimit: true
    })

    const continuation = await usageLimitContinueMutation({
      sessionId: SESSION_ID,
      cut: { turnItemId: 'item:turn-steered-cut', resetsAt: RESETS_AT },
      at: RESETS_AT + 1_000,
      expectedRuntimeFence: 1
    })
    expect(continuation.body.connectorClaim).toEqual({
      cutTurnId: 'item:turn-steered-cut',
      cutKind: 'usage_limit',
      origin: [],
      reportConversation: THREAD
    })

    const opener2 = r.admitMessage(continuation.envelope.clientOperationId, continuation.body)
    expect(r.startTurn(opener2, RESETS_AT + 2_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-steered-resumed',
      opener: opener2,
      outcome: 'success',
      at: RESETS_AT + 3_000,
      assistantText: REPLY_TEXT
    })

    const finalEnd = r.postedThreadReplies().turnEndedEvents.at(-1)
    expect(finalEnd).toMatchObject({ origin: 'delivery', lastAssistantMessage: REPLY_TEXT })
    expect(finalEnd).not.toHaveProperty('answerDeliveryId')
  })
})
