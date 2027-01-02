import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { workspaceOfConversation } from '../bots/access/bot-stamped-askers'
import { runningTurnAnswerDeliveryId, type ConversationChat } from './external-conversation-chat'
import { isConversationReport } from './external-conversation-turn-opener'
import {
  LINK,
  NOW,
  REPLY_TEXT,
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
})

describe('the request of a turn that a message sent into the one before began', () => {
  const askedBy = (userId: string, id = `d-${userId}`): AgentJournalMessageItem => ({
    ...slackDelivery(id, 'Go.'),
    asker: { source: 'slack', userId, role: 'member', place: { kind: 'public_channel', id: 'C1' } }
  })
  const mail: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Done.' }],
    connectorClaim: {
      cutTurnId: 'turn-cut',
      cutKind: 'restart',
      origin: [{ account: 'acct-1', conversation: THREAD, deliveryId: 'd-first' }]
    }
  }

  it.each([
    ['the writer’s first, when both are theirs', askedBy('ada', 'd-first'), 'ada', 'd-first'],
    ['the later writer’s own', askedBy('ada'), 'sam', 'd-sam'],
    ['the later writer’s own after a report', mail, 'sam', 'd-sam']
  ])('is %s', (_name, opener, userId, expected) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the function under test reads publishedWork alone
    const chat = {
      publishedWork: () => ({
        activeTurnOpener: { body: opener },
        activeTurnBegunBy: { body: askedBy(userId) }
      })
    } as unknown as ConversationChat
    const chats = { current: () => chat, ensure: async () => chat, onChanged: () => () => {} }
    const person = {
      kind: 'person',
      source: 'slack',
      workspaceId: workspaceOfConversation(THREAD),
      userId,
      role: 'member'
    } as const
    expect(runningTurnAnswerDeliveryId(chats, SESSION_ID, LINK, [person])).toBe(expected)
  })
})
