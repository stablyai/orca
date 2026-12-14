import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { fillJournalConnectorReplies } from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import { storedMessageBody } from '../native-chat/agent-session-journal/durable-rows/journal-storage-schema'
import { continuationEnvelopeOf } from '../native-chat/agent-session-wire/recovery/structured-agent-session-restart-continuation-envelope'
import { usageLimitContinueMutation } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue-message'
import { conversationHeardTurn } from './external-conversation-restart-cuts'
import {
  claimsConversationReport,
  isConversationReport,
  opensConversationReport
} from './external-conversation-turn-opener'
import {
  LINK,
  NOW,
  OTHER_THREAD,
  REPLY_TEXT,
  RESETS_AT,
  RESTART_ACTIVITY,
  SESSION_ID,
  THREAD,
  WORKTREE_ID
} from './external-conversation-report-continuation.test-fixture'
import { createReportContinuationRig } from './external-conversation-report-continuation-rig.test-fixture'

const usageLimitContinue = (turnItemId: string, at: number, resetsAt = RESETS_AT) =>
  usageLimitContinueMutation({
    sessionId: SESSION_ID,
    cut: { turnItemId, resetsAt },
    at,
    expectedRuntimeFence: 1
  })

const restartContinue = (workId: string, id: string) =>
  continuationEnvelopeOf(SESSION_ID, 1, { activity: RESTART_ACTIVITY, work: { id: workId } }, id)

const slackDelivery = (deliveryId: string, text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  origin: 'connector',
  connectorConversation: THREAD,
  connectorDelivery: { account: 'acct-1', conversation: THREAD, deliveryId },
  blocks: [{ type: 'text', text }]
})

const expectReportReply = (
  posted: ReturnType<ReturnType<typeof createReportContinuationRig>['postedThreadReplies']>
) => {
  expect(posted.outboxAnswers).toEqual([])
  expect(posted.turnEndedEvents).toEqual([
    expect.objectContaining({
      kind: 'turn-ended',
      stopReason: 'success',
      origin: 'delivery',
      turnFor: 'owner',
      lastAssistantMessage: REPLY_TEXT
    })
  ])
}

const expectUsageLimitPausedEnd = (resetsAt = RESETS_AT) =>
  expect.objectContaining({
    kind: 'turn-ended',
    stopReason: 'failure',
    stateOnly: true,
    resumes: true,
    failure: expect.objectContaining({
      category: 'usage_limit',
      usageLimit: expect.objectContaining({ resetsAt })
    })
  })

describe('report turn continuation keeps its connector thread link', () => {
  let rig: ReturnType<typeof createReportContinuationRig> | null = null

  beforeEach(() => {
    rig = createReportContinuationRig()
  })

  afterEach(() => {
    rig?.cleanup()
    rig = null
  })

  it('case (a): usage-limit cut report turn (multi-hop) emits stateOnly resumes end like Slack-message turns, then posts final answer once', async () => {
    const r = rig!
    const reportBody = r.buildRealWorkerDoneBody()
    expect(isConversationReport(reportBody)).toBe(true)

    const opener1 = r.admitMessage('msg-worker-done', reportBody)
    expect(r.startTurn(opener1, NOW)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-1',
      opener: opener1,
      outcome: 'failure',
      at: NOW + 1_000,
      assistantText: 'Partial step text before cut 1.',
      usageLimit: true
    })
    expect(r.postedThreadReplies().turnEndedEvents).toEqual([expectUsageLimitPausedEnd()])
    expect(r.postedThreadReplies().turnEndedMessages).toEqual([])

    const cont1 = await usageLimitContinue('item:turn-1', RESETS_AT + 1_000)
    expect(cont1.body.connectorClaim).toEqual({
      cutTurnId: 'item:turn-1',
      cutKind: 'usage_limit',
      origin: [],
      reportConversation: THREAD
    })

    const opener2 = r.admitMessage(cont1.envelope.clientOperationId, cont1.body)
    expect(r.startTurn(opener2, RESETS_AT + 2_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-2',
      opener: opener2,
      outcome: 'failure',
      at: RESETS_AT + 3_000,
      assistantText: 'Partial step text before cut 2.',
      usageLimit: true
    })
    expect(r.postedThreadReplies().turnEndedEvents).toEqual([
      expectUsageLimitPausedEnd(),
      expectUsageLimitPausedEnd()
    ])
    expect(r.postedThreadReplies().turnEndedMessages).toEqual([])

    const cont2 = await usageLimitContinue('item:turn-2', RESETS_AT + 61_000, RESETS_AT + 60_000)
    expect(cont2.body.connectorClaim).toEqual({
      cutTurnId: 'item:turn-2',
      cutKind: 'usage_limit',
      origin: [],
      reportConversation: THREAD
    })

    const opener3 = r.admitMessage(cont2.envelope.clientOperationId, cont2.body)
    expect(r.startTurn(opener3, RESETS_AT + 62_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-3',
      opener: opener3,
      outcome: 'success',
      at: RESETS_AT + 65_000,
      assistantText: REPLY_TEXT
    })

    expect(r.postedThreadReplies().outboxAnswers).toEqual([])
    expect(r.postedThreadReplies().turnEndedMessages).toEqual([REPLY_TEXT])
    expect(r.postedThreadReplies().turnEndedEvents).toEqual([
      expectUsageLimitPausedEnd(),
      expectUsageLimitPausedEnd(),
      expect.objectContaining({
        kind: 'turn-ended',
        stopReason: 'success',
        origin: 'delivery',
        turnFor: 'owner',
        lastAssistantMessage: REPLY_TEXT
      })
    ])
  })

  it('case (b): worker_done report turn cut by restart and continued posts to thread (turn cut and send cut)', async () => {
    const r = rig!
    const reportBody = r.buildRealWorkerDoneBody()
    const opener1 = r.admitMessage('msg-worker-done-restart', reportBody)
    expect(r.startTurn(opener1, NOW)).toBe(true)
    r.simulateRestartAfterCut({
      turnItemId: 'item:turn-restart-1',
      turnId: 'provider-turn-restart-1',
      opener: opener1,
      at: NOW + 1_000
    })

    const continuation = await restartContinue(
      'provider-turn-restart-1',
      'msg-restart-continue-report'
    )
    expect(continuation.body.connectorClaim).toEqual({
      cutTurnId: 'provider-turn-restart-1',
      cutKind: 'restart',
      origin: [],
      reportConversation: THREAD
    })

    const opener2 = r.admitMessage(continuation.envelope.clientOperationId, continuation.body)
    expect(
      conversationHeardTurn(
        { link: LINK, workspace: { worktreeId: WORKTREE_ID, sshHostId: null } },
        opener2
      )
    ).toBe(true)
    expect(r.startTurn(opener2, NOW + 5_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-restart-2',
      opener: opener2,
      outcome: 'success',
      at: NOW + 8_000,
      assistantText: REPLY_TEXT
    })

    expectReportReply(r.postedThreadReplies())

    const openerSendCut = r.admitMessage('msg-worker-done-send-cut', reportBody)
    r.simulateRestartAfterCut()
    const sendCutCont = await restartContinue(
      'msg-worker-done-send-cut',
      'msg-restart-continue-send-cut'
    )
    expect(openerSendCut.itemId).toBe(agentJournalSubmissionKey('msg-worker-done-send-cut'))
    expect(sendCutCont.body.connectorClaim).toEqual({
      cutTurnId: 'msg-worker-done-send-cut',
      cutKind: 'restart',
      origin: [],
      reportConversation: THREAD
    })
  })

  it('case (c): Slack-message turn cut by usage limit or restart still posts once (no double post)', async () => {
    const r = rig!
    const opener1 = r.admitMessage('msg-delivery-1', slackDelivery('d-1', 'check PR #123'))
    r.startTurn(opener1, NOW)
    await r.endTurn({
      turnItemId: 'item:turn-1',
      opener: opener1,
      outcome: 'failure',
      at: NOW + 1_000,
      usageLimit: true
    })

    const cont1 = await usageLimitContinue('item:turn-1', RESETS_AT + 1_000)
    expect(cont1.body.connectorClaim?.origin.map((s) => s.deliveryId)).toEqual(['d-1'])
    expect(cont1.body.connectorClaim?.reportConversation).toBeUndefined()

    const opener2 = r.admitMessage(cont1.envelope.clientOperationId, cont1.body)
    expect(r.startTurn(opener2, RESETS_AT + 2_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-2',
      opener: opener2,
      outcome: 'success',
      at: RESETS_AT + 5_000,
      assistantText: REPLY_TEXT
    })
    expect(r.postedThreadReplies().outboxAnswers).toEqual([
      { deliveryId: 'd-1', outcome: 'answered', prose: REPLY_TEXT }
    ])
    expect(r.postedThreadReplies().turnEndedEvents).toEqual([
      expectUsageLimitPausedEnd(),
      expect.objectContaining({ kind: 'turn-ended', stopReason: 'success', stateOnly: true })
    ])
    expect(r.postedThreadReplies().turnEndedMessages).toEqual([])

    const opener3 = r.admitMessage(
      'msg-delivery-restart',
      slackDelivery('d-restart', 'check again')
    )
    r.startTurn(opener3, RESETS_AT + 10_000)
    r.simulateRestartAfterCut({
      turnItemId: 'item:turn-restart-1',
      turnId: 'provider-turn-restart-1',
      opener: opener3,
      at: RESETS_AT + 11_000
    })
    const cont2 = await restartContinue('provider-turn-restart-1', 'msg-restart-continue-delivery')
    expect(cont2.body.connectorClaim?.origin.map((s) => s.deliveryId)).toEqual(['d-restart'])
    expect(cont2.body.connectorClaim?.reportConversation).toBeUndefined()

    const opener4 = r.admitMessage(cont2.envelope.clientOperationId, cont2.body)
    expect(r.startTurn(opener4, RESETS_AT + 15_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-restart-2',
      opener: opener4,
      outcome: 'success',
      at: RESETS_AT + 18_000,
      assistantText: REPLY_TEXT
    })
    expect(r.postedThreadReplies().outboxAnswers).toEqual([
      { deliveryId: 'd-1', outcome: 'answered', prose: REPLY_TEXT },
      { deliveryId: 'd-restart', outcome: 'answered', prose: REPLY_TEXT }
    ])
    expect(r.postedThreadReplies().turnEndedEvents).toEqual([
      expect.objectContaining({ kind: 'turn-ended', stopReason: 'success', stateOnly: true })
    ])
    expect(r.postedThreadReplies().turnEndedMessages).toEqual([])
  })

  it('case (d): uncut worker_done report turn posts once', async () => {
    const r = rig!
    const opener = r.admitMessage('msg-worker-done', r.buildRealWorkerDoneBody())
    expect(r.startTurn(opener, NOW)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-1',
      opener,
      outcome: 'success',
      at: NOW + 3_000,
      assistantText: REPLY_TEXT
    })

    expectReportReply(r.postedThreadReplies())
  })

  it('case (e): cut report turn stays in Orca when unlinked, relinked to another thread, or linked to home chat', async () => {
    const r = rig!
    const opener1 = r.admitMessage('msg-worker-done', r.buildRealWorkerDoneBody())
    expect(r.startTurn(opener1, NOW)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-1',
      opener: opener1,
      outcome: 'failure',
      at: NOW + 1_000,
      usageLimit: true
    })

    r.setLinks([])
    expect(
      (await usageLimitContinue('item:turn-1', RESETS_AT + 1_000)).body.connectorClaim
    ).toBeUndefined()

    r.setLinks([{ ...LINK, bot: { kind: 'bot-chat', botId: 'agent-example' } }])
    expect(
      (await usageLimitContinue('item:turn-1', RESETS_AT + 2_000)).body.connectorClaim
    ).toBeUndefined()

    r.setLinks([{ ...LINK }])
    const contClaimed = await usageLimitContinue('item:turn-1', RESETS_AT + 3_000)
    expect(contClaimed.body.connectorClaim?.reportConversation).toEqual(THREAD)

    const opener2 = r.admitMessage(contClaimed.envelope.clientOperationId, contClaimed.body)
    expect(r.startTurn(opener2, RESETS_AT + 4_000)).toBe(true)
    r.setLinks([{ ...LINK, ...OTHER_THREAD }])
    await r.endTurn({
      turnItemId: 'item:turn-2',
      opener: opener2,
      outcome: 'success',
      at: RESETS_AT + 6_000,
      assistantText: REPLY_TEXT
    })

    expect(r.postedThreadReplies().turnEndedEvents).toEqual([expectUsageLimitPausedEnd()])
    expect(
      conversationHeardTurn(
        {
          link: { ...LINK, ...OTHER_THREAD },
          workspace: { worktreeId: WORKTREE_ID, sshHostId: null }
        },
        opener2
      )
    ).toBe(false)
  })

  it('case (f): report turn usage-limit end matches Slack-message turn; auto-continue off emits send-again failure; restart loses nothing', async () => {
    const r = rig!
    const reportBody = r.buildRealWorkerDoneBody()

    // 1. Cut Slack-message turn vs cut report turn with auto-continue ON emit the same stateOnly/resumes shape.
    const slackOpener = r.admitMessage('msg-slack-parity', slackDelivery('d-parity', 'run check'))
    r.startTurn(slackOpener, NOW)
    await r.endTurn({
      turnItemId: 'item:turn-slack-parity',
      opener: slackOpener,
      outcome: 'failure',
      at: NOW + 1_000,
      assistantText: 'Partial from Slack turn.',
      usageLimit: true
    })
    const slackCutEvent = r.postedThreadReplies().turnEndedEvents[0]

    const reportOpener = r.admitMessage('msg-report-parity', reportBody)
    expect(r.startTurn(reportOpener, NOW + 5_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-report-parity',
      opener: reportOpener,
      outcome: 'failure',
      at: NOW + 6_000,
      assistantText: 'Partial before usage limit.',
      usageLimit: true
    })
    const reportCutEvent = r.postedThreadReplies().turnEndedEvents[1]
    expect(reportCutEvent).toMatchObject({
      kind: slackCutEvent?.kind,
      conversation: slackCutEvent?.conversation,
      paneKey: slackCutEvent?.paneKey,
      stopReason: slackCutEvent?.stopReason,
      stateOnly: slackCutEvent?.stateOnly,
      resumes: slackCutEvent?.resumes,
      failure: slackCutEvent?.failure
    })
    expect(reportCutEvent).not.toHaveProperty('lastAssistantMessage')
    expect(r.postedThreadReplies().turnEndedEvents).toEqual([
      expectUsageLimitPausedEnd(),
      expectUsageLimitPausedEnd()
    ])

    // 2. Restart between cut and auto-continue loses nothing: the cut status was already emitted
    //    (nothing held in memory), and after restart the continuation still posts the final answer once.
    r.simulateRestartAfterCut()
    const contAfterRestart = await usageLimitContinue('item:turn-report-parity', RESETS_AT + 1_000)
    expect(contAfterRestart.body.connectorClaim).toEqual({
      cutTurnId: 'item:turn-report-parity',
      cutKind: 'usage_limit',
      origin: [],
      reportConversation: THREAD
    })
    const contOpener = r.admitMessage(
      contAfterRestart.envelope.clientOperationId,
      contAfterRestart.body
    )
    expect(r.startTurn(contOpener, RESETS_AT + 2_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-report-after-restart',
      opener: contOpener,
      outcome: 'success',
      at: RESETS_AT + 3_000,
      assistantText: REPLY_TEXT
    })
    expectReportReply(r.postedThreadReplies())

    // 3. Auto-continue OFF: emits stateOnly usage_limit failure WITHOUT resumes (the "send again then" failure)
    //    and without leaking partial text.
    r.setDisposition('ended')
    const offOpener = r.admitMessage('msg-report-off', reportBody)
    expect(r.startTurn(offOpener, RESETS_AT + 10_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-report-off',
      opener: offOpener,
      outcome: 'failure',
      at: RESETS_AT + 11_000,
      assistantText: 'Partial while auto-continue off.',
      usageLimit: true
    })
    const offEvents = r.postedThreadReplies().turnEndedEvents
    expect(offEvents).toEqual([
      expect.objectContaining({
        kind: 'turn-ended',
        stopReason: 'success',
        origin: 'delivery',
        lastAssistantMessage: REPLY_TEXT
      }),
      expect.objectContaining({
        kind: 'turn-ended',
        stopReason: 'failure',
        stateOnly: true,
        failure: expect.objectContaining({
          category: 'usage_limit',
          usageLimit: expect.objectContaining({ resetsAt: RESETS_AT })
        })
      })
    ])
    expect(offEvents[1]).not.toHaveProperty('resumes')
    expect(offEvents[1]).not.toHaveProperty('lastAssistantMessage')
  })

  it('case (f2): no double post on NO_REPLY, already-filled steered delivery, or chained report -> steered delivery', async () => {
    const r = rig!
    const reportBody = r.buildRealWorkerDoneBody()

    // 1. Restart cut with partial text + NO_REPLY continuation -> no lastAssistantMessage emitted.
    const opener1 = r.admitMessage('msg-report-partial', reportBody)
    expect(r.startTurn(opener1, NOW)).toBe(true)
    r.simulateRestartAfterCut({
      turnItemId: 'item:turn-partial-1',
      turnId: 'provider-turn-partial-1',
      opener: opener1,
      at: NOW + 1_000,
      assistantText: 'Partial answer already sent.'
    })
    const cont1 = await restartContinue('provider-turn-partial-1', 'msg-continue-quiet')
    const opener2 = r.admitMessage(cont1.envelope.clientOperationId, cont1.body)
    expect(r.startTurn(opener2, NOW + 3_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-partial-2',
      opener: opener2,
      outcome: 'success',
      at: NOW + 5_000,
      assistantText: 'NO_REPLY'
    })
    expect(r.postedThreadReplies().turnEndedEvents).toEqual([
      expect.objectContaining({ kind: 'turn-ended', stopReason: 'success', origin: 'delivery' })
    ])
    expect(r.postedThreadReplies().turnEndedEvents[0]).not.toHaveProperty('lastAssistantMessage')

    // 2. Three-hop chained-origin: report turn cut (hop 1) -> continuation with origin: [] (hop 2) ->
    //    Slack delivery steered into hop 2 and cut again -> hop 3 claim MUST carry the steered delivery.
    const hop1 = r.admitMessage('msg-hop1-report', reportBody)
    expect(r.startTurn(hop1, NOW + 10_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-hop-1',
      opener: hop1,
      outcome: 'failure',
      at: NOW + 11_000,
      usageLimit: true
    })
    const contHop2 = await usageLimitContinue('item:turn-hop-1', RESETS_AT + 1_000)
    expect(contHop2.body.connectorClaim?.origin).toEqual([])
    const hop2 = r.admitMessage(contHop2.envelope.clientOperationId, contHop2.body)
    r.admitMessage('msg-hop2-steer', slackDelivery('d-hop2-steer', 'also check tests'), {
      answeredInTurn: { turnItemId: 'item:turn-hop-2', via: 'steer' }
    })
    expect(r.startTurn(hop2, RESETS_AT + 2_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-hop-2',
      opener: hop2,
      outcome: 'failure',
      at: RESETS_AT + 3_000,
      usageLimit: true
    })
    const contHop3 = await usageLimitContinue('item:turn-hop-2', RESETS_AT + 4_000)
    expect(contHop3.body.connectorClaim?.origin.map((s) => s.deliveryId)).toEqual(['d-hop2-steer'])
    expect(contHop3.body.connectorClaim?.reportConversation).toBeUndefined()
    const hop3 = r.admitMessage(contHop3.envelope.clientOperationId, contHop3.body)
    expect(r.startTurn(hop3, RESETS_AT + 5_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-hop-3',
      opener: hop3,
      outcome: 'success',
      at: RESETS_AT + 6_000,
      assistantText: REPLY_TEXT
    })
    expect(r.postedThreadReplies().outboxAnswers).toEqual([
      { deliveryId: 'd-hop2-steer', outcome: 'answered', prose: REPLY_TEXT }
    ])
    expect(r.postedThreadReplies().turnEndedMessages).toEqual([])

    // 3. Already-filled steered Slack delivery in a cut report turn: turn row exists and resolves
    //    to reportBody, so only the filledTurnIds guard prevents a duplicate reportConversation claim.
    const openerFilled = r.admitMessage('msg-report-filled', reportBody)
    r.admitMessage('msg-steered-filled', slackDelivery('d-steered-filled', 'also check lint'), {
      answeredInTurn: { turnItemId: 'item:turn-steered-filled', via: 'steer' }
    })
    expect(r.startTurn(openerFilled, RESETS_AT + 10_000)).toBe(true)
    fillJournalConnectorReplies(
      r.journalDb,
      [
        {
          account: 'acct-1',
          deliveryId: 'd-steered-filled',
          outcome: 'answered',
          answerDeliveryId: 'd-steered-filled',
          turnItemId: 'item:turn-steered-filled',
          prose: 'Already posted via outbox.'
        }
      ],
      RESETS_AT + 11_000
    )
    await r.endTurn({
      turnItemId: 'item:turn-steered-filled',
      opener: openerFilled,
      outcome: 'failure',
      at: RESETS_AT + 12_000,
      usageLimit: true
    })
    expect(
      (await usageLimitContinue('item:turn-steered-filled', RESETS_AT + 13_000)).body.connectorClaim
    ).toBeUndefined()
  })

  it('old-format stored connectorClaim without reportConversation stays readable and tolerated', () => {
    const r = rig!
    const stored = r.admitMessage('msg-old-format', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Continue where you left off.' }],
      connectorClaim: {
        cutTurnId: 'item:old-turn',
        cutKind: 'usage_limit',
        origin: [{ account: 'acct-1', conversation: THREAD, deliveryId: 'd-old' }]
      }
    })
    const parsed = storedMessageBody.parse(stored.body)
    expect(parsed.connectorClaim).toEqual({
      cutTurnId: 'item:old-turn',
      cutKind: 'usage_limit',
      origin: [{ account: 'acct-1', conversation: THREAD, deliveryId: 'd-old' }]
    })
    expect(parsed.connectorClaim?.reportConversation).toBeUndefined()
    expect(claimsConversationReport(stored.body, THREAD)).toBe(false)
    expect(opensConversationReport(stored.body, LINK)).toBe(false)
    expect(
      conversationHeardTurn(
        { link: LINK, workspace: { worktreeId: WORKTREE_ID, sshHostId: null } },
        stored
      )
    ).toBe(true)
  })

  it('ordering invariant: unlink or relink during final await (workers.check) before emit keeps reply in Orca', async () => {
    const r = rig!
    const reportBody = r.buildRealWorkerDoneBody()
    const opener1 = r.admitMessage('msg-worker-done-race', reportBody)
    expect(r.startTurn(opener1, NOW)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-race-1',
      opener: opener1,
      outcome: 'failure',
      at: NOW + 1_000,
      usageLimit: true
    })

    const cont = await usageLimitContinue('item:turn-race-1', RESETS_AT + 1_000)
    expect(cont.body.connectorClaim?.reportConversation).toEqual(THREAD)

    const opener2 = r.admitMessage(cont.envelope.clientOperationId, cont.body)
    expect(r.startTurn(opener2, RESETS_AT + 2_000)).toBe(true)
    // Unlink during workers.check() — the final await right before emit.
    r.onNextWorkersRead(() => r.setLinks([]))
    await r.endTurn({
      turnItemId: 'item:turn-race-2',
      opener: opener2,
      outcome: 'success',
      at: RESETS_AT + 5_000,
      assistantText: REPLY_TEXT
    })
    expect(r.postedThreadReplies().turnEndedEvents).toEqual([expectUsageLimitPausedEnd()])

    // Unlink or relink during workers.check() on a usage-limit cut of a report turn keeps the status in Orca too.
    r.setLinks([{ ...LINK }])
    const openerCutRace = r.admitMessage('msg-worker-done-cut-race', reportBody)
    expect(r.startTurn(openerCutRace, RESETS_AT + 5_500)).toBe(true)
    r.onNextWorkersRead(() => r.setLinks([]))
    await r.endTurn({
      turnItemId: 'item:turn-cut-race',
      opener: openerCutRace,
      outcome: 'failure',
      at: RESETS_AT + 5_800,
      usageLimit: true
    })
    r.setLinks([{ ...LINK }])
    expect(r.startTurn(openerCutRace, RESETS_AT + 5_850)).toBe(true)
    r.onNextWorkersRead(() => r.setLinks([{ ...LINK, ...OTHER_THREAD }]))
    await r.endTurn({
      turnItemId: 'item:turn-cut-race-relink',
      opener: openerCutRace,
      outcome: 'failure',
      at: RESETS_AT + 5_900,
      usageLimit: true
    })
    expect(r.postedThreadReplies().turnEndedEvents).toEqual([expectUsageLimitPausedEnd()])

    // Relink A -> B before turn-end captures `linked`, then back B -> A during workers.check():
    // stale captured destination B must still be rejected.
    r.setLinks([{ ...LINK }])
    expect(r.startTurn(opener2, RESETS_AT + 6_000)).toBe(true)
    r.setLinks([{ ...LINK, ...OTHER_THREAD }])
    r.onNextWorkersRead(() => r.setLinks([{ ...LINK }]))
    await r.endTurn({
      turnItemId: 'item:turn-race-3',
      opener: opener2,
      outcome: 'success',
      at: RESETS_AT + 9_000,
      assistantText: REPLY_TEXT
    })
    expect(r.postedThreadReplies().turnEndedEvents).toEqual([expectUsageLimitPausedEnd()])
  })

  it('non-Slack linked chat keeps today’s full failed end on usage limit while preserving continuation link', async () => {
    const r = rig!
    const linear = { source: 'linear' as const, externalId: 'example-org:EX-123' }
    r.setLinks([{ ...LINK, ...linear, place: 'EX-123' }])

    const opener1 = r.admitMessage('msg-linear-report', r.buildRealWorkerDoneBody())
    expect(r.startTurn(opener1, NOW)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-linear-1',
      opener: opener1,
      outcome: 'failure',
      at: NOW + 1_000,
      assistantText: 'Partial Linear update.',
      usageLimit: true
    })

    const cutEvents = r.postedThreadReplies().turnEndedEvents
    expect(cutEvents).toEqual([
      expect.objectContaining({
        kind: 'turn-ended',
        conversation: linear,
        stopReason: 'failure',
        origin: 'delivery',
        lastAssistantMessage: 'Partial Linear update.',
        failure: expect.objectContaining({ category: 'usage_limit' })
      })
    ])
    expect(cutEvents[0]).not.toHaveProperty('stateOnly')
    expect(cutEvents[0]).not.toHaveProperty('resumes')

    const cont = await usageLimitContinue('item:turn-linear-1', RESETS_AT + 1_000)
    expect(cont.body.connectorClaim).toEqual({
      cutTurnId: 'item:turn-linear-1',
      cutKind: 'usage_limit',
      origin: [],
      reportConversation: linear
    })
    const opener2 = r.admitMessage(cont.envelope.clientOperationId, cont.body)
    expect(r.startTurn(opener2, RESETS_AT + 2_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-linear-2',
      opener: opener2,
      outcome: 'success',
      at: RESETS_AT + 3_000,
      assistantText: REPLY_TEXT
    })

    expect(r.postedThreadReplies().turnEndedEvents).toEqual([
      expect.objectContaining({
        kind: 'turn-ended',
        conversation: linear,
        stopReason: 'failure',
        origin: 'delivery',
        lastAssistantMessage: 'Partial Linear update.'
      }),
      expect.objectContaining({
        kind: 'turn-ended',
        conversation: linear,
        stopReason: 'success',
        origin: 'delivery',
        lastAssistantMessage: REPLY_TEXT
      })
    ])
  })
})
