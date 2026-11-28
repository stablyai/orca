import { expect, onTestFinished } from 'vitest'
import {
  CONNECTOR_PATHS,
  CONNECTOR_REPLIES_OUTBOX_FEATURE
} from '../../shared/connectors/connector-cloud-contract'
import {
  CONNECTOR_SLACK_PRESENTATION_EVENTS_PATH,
  CONNECTOR_SLACK_PRESENTATION_FEATURE,
  CONNECTOR_SLACK_PRESENTATION_TEXT_FEATURE,
  CONNECTOR_SLACK_PRESENTATION_TURN_END_FEATURE,
  SlackAnswerPresentationSchema,
  slackAnswerText
} from '../../shared/connectors/slack-answer-presentation'
import type { ConnectorReplyBody } from './connector-replies'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorFailure } from './connector-cloud-request'
import { ConnectorTurnEvents } from './connector-turn-events'
import {
  isRecord,
  pollClientHarness,
  SERVER_NOW,
  settle
} from './connector-poll-client.test-fixture'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import { fakeSeam } from './fake-connector-seam.test-fixture'

export const row: JournalConnectorReplyRow = {
  account: 'ada',
  deliveryId: 'd1',
  conversation: { source: 'slack', externalId: 'T0TEAM:C0CHANNEL:1.0:U0BOT' },
  sessionId: 'chat-1',
  epoch: 'e',
  messageId: 'm1',
  queued: false,
  fill: { outcome: 'answered', answerDeliveryId: 'd1', prose: 'The fix is in.', filledAt: 1 }
}

export const refusal = (status: number, error: string): ConnectorFailure => ({
  ok: false,
  status,
  error,
  retryAfterMs: null
})

export async function acceptReplyPage() {
  const rows = Array.from({ length: 201 }, (_, index): JournalConnectorReplyRow => {
    const deliveryId = `d${String(index).padStart(3, '0')}`
    return {
      ...row,
      deliveryId,
      fill: { ...row.fill!, answerDeliveryId: deliveryId }
    }
  })
  const sent = new Set<string>()
  let reads = 0
  const events = new ConnectorTurnEvents(h.userDataPath, 'ada', undefined, {
    journal: () => ({
      read: async () => rows,
      readOwed: async (_account, after, limit) => {
        reads += 1
        return rows
          .filter(({ deliveryId }) => !sent.has(deliveryId) && (!after || deliveryId > after))
          .slice(0, limit)
      },
      fillOutcomes: async () => false,
      sent: async (keys) => keys.forEach(({ deliveryId }) => sent.add(deliveryId))
    }),
    onOwed: () => {},
    post: async () => ({ ok: true, value: {} }),
    hostName: () => 'laptop'
  })
  try {
    events.useCloudFeatures(
      new Set([CONNECTOR_REPLIES_OUTBOX_FEATURE, CONNECTOR_SLACK_PRESENTATION_FEATURE])
    )
    events.useReplyFlush(() => {})
    await events.drainReplies()
    await events.drainReplies()
    const beforeAcceptance = reads
    expect(events.next(1)?.batch).not.toContainEqual(
      expect.objectContaining({ answerDeliveryId: 'd200' })
    )
    while (sent.size < 200) {
      const head = events.next(1)
      expect(head).not.toBeNull()
      expect(head?.batch).not.toContainEqual(expect.objectContaining({ answerDeliveryId: 'd200' }))
      events.accepted(head!.stamp)
      await events.drainReplies()
    }
    expect(events.next(1)?.batch).toMatchObject([{ kind: 'reply', answerDeliveryId: 'd200' }])
    return { beforeAcceptance, afterAcceptance: reads }
  } finally {
    events.clear()
  }
}

export const h = pollClientHarness()
const typedAnswer = SlackAnswerPresentationSchema.parse({
  v: 1,
  text: 'The count rose.',
  visual: {
    kind: 'bar',
    title: 'Builds',
    source: 'Build report',
    axis: 'Window',
    unit: 'count',
    labels: ['Monday', 'Tuesday'],
    series: [{ label: 'Builds', values: [2, 3] }]
  }
})
export const preparedEnd = {
  kind: 'turn-ended',
  conversation: { source: 'slack', externalId: 'T1:C1:1792.9:U5' },
  worktreeId: 'w1',
  paneKey: 'p1',
  turnId: SERVER_NOW - 1_000,
  at: SERVER_NOW,
  stopReason: 'success',
  lastAssistantMessage: slackAnswerText(typedAnswer),
  presentation: typedAnswer
} satisfies ConversationEvent

export async function recoverParkedReply({
  route,
  withdrawn
}: {
  route: 'direct' | 'events'
  withdrawn: boolean
}) {
  const feature = route === 'events' ? [CONNECTOR_REPLIES_OUTBOX_FEATURE] : []
  const capable = [
    CONNECTOR_SLACK_PRESENTATION_FEATURE,
    CONNECTOR_SLACK_PRESENTATION_TURN_END_FEATURE
  ]
  const rows = new Map<string, JournalConnectorReplyRow>()
  const acknowledged: string[] = []
  const direct: ConnectorReplyBody[] = []
  let reads = 0
  let accepting = false
  const events = new ConnectorTurnEvents(h.userDataPath, 'ada', undefined, {
    journal: () => ({
      read: async () => [...rows.values()],
      readOwed: async (_account, after, limit) => {
        reads++
        return [...rows.values()]
          .filter((entry) => after === null || entry.deliveryId > after)
          .slice(0, limit)
      },
      fillOutcomes: async () => false,
      sent: async (keys) =>
        keys.forEach(({ deliveryId }) => {
          acknowledged.push(deliveryId)
          rows.delete(deliveryId)
        })
    }),
    onOwed: () => {},
    post: async (body) => {
      direct.push(body)
      return body.presentation && !accepting
        ? refusal(400, 'invalid_request')
        : { ok: true, value: {} }
    },
    hostName: () => 'laptop'
  })
  h.fake.features = withdrawn ? feature : [...feature, ...capable]
  h.fake.presentedEventStatus = 400
  const { client, emit } = h.startClient(fakeSeam(), events)
  onTestFinished(() => client.stop())
  await settle()
  rows.set(row.deliveryId, {
    ...row,
    fill: {
      ...row.fill!,
      prose: slackAnswerText(typedAnswer),
      presentation: typedAnswer,
      turnStartedAt: 8
    }
  })
  emit(preparedEnd)
  await events.drainReplies()
  await settle()
  // The initial parser refusal may replace its hello before definitively rejecting this batch.
  h.poll([])
  await settle(12_000)
  expect(rows.has('d1')).toBe(true)
  const stateOnly = h.fake.events.find(
    (item) => isRecord(item) && item.turnId === preparedEnd.turnId && item.stateOnly
  )
  expect(stateOnly).toBeDefined()
  expect(stateOnly).not.toHaveProperty('presentation')
  expect(stateOnly).not.toHaveProperty('lastAssistantMessage')
  const work = () => ({
    reads,
    direct: direct.length,
    requests: h.fake.requestsTo(CONNECTOR_PATHS.events).length,
    compatibility: h.fake.requestsTo(CONNECTOR_SLACK_PRESENTATION_EVENTS_PATH).length
  })
  const parkedWork = work()
  await settle(10 * 60_000)
  const idleWork = work()

  rows.set('d2', { ...row, deliveryId: 'd2', fill: { ...row.fill!, answerDeliveryId: 'd2' } })
  await events.drainReplies()
  await settle()
  expect(acknowledged).toEqual(['d2'])
  expect(rows.has('d1')).toBe(true)

  accepting = true
  h.fake.presentedEventStatus = undefined
  h.fake.features = [
    ...feature,
    CONNECTOR_SLACK_PRESENTATION_TEXT_FEATURE,
    CONNECTOR_SLACK_PRESENTATION_TURN_END_FEATURE
  ]
  h.fake.answerPoll({ status: 409, body: { error: 'hello_required', reason: 'features' } })
  await settle(32_000)
  expect(acknowledged).toEqual(['d2', 'd1'])
  const recovered = route === 'events' ? h.fake.events : direct.slice(parkedWork.direct)
  expect(recovered.filter((item) => isRecord(item) && item.answerDeliveryId === 'd1')).toEqual([
    expect.objectContaining({ turnId: 8, presentation: typedAnswer })
  ])
  expect(
    h.fake.events.filter(
      (item) => isRecord(item) && item.turnId === preparedEnd.turnId && item.presentation
    )
  ).toHaveLength(1)
  return { parkedWork, idleWork }
}

export async function recoverOversizedReply() {
  h.fake.features = [
    CONNECTOR_SLACK_PRESENTATION_FEATURE,
    CONNECTOR_SLACK_PRESENTATION_TURN_END_FEATURE
  ]
  h.fake.presentedEventStatus = 413
  const events = new ConnectorTurnEvents(h.userDataPath, 'ada')
  const first = h.startClient(fakeSeam(), events)
  onTestFinished(() => first.client.stop())
  await settle()
  first.emit(preparedEnd)
  await settle()
  const compatibleRequests = () => h.fake.requestsTo(CONNECTOR_SLACK_PRESENTATION_EVENTS_PATH)
  const beforeIdle = compatibleRequests().length
  await settle(61_000)
  const afterIdle = compatibleRequests().length
  first.client.stop()
  // Accumulate the pressure without transport receipts consuming the ordinary queue.
  for (let index = 1; index <= 201; index++) {
    events.observe({
      ...preparedEnd,
      turnId: preparedEnd.turnId + index,
      presentation: undefined,
      lastAssistantMessage: 'Ordinary words.'
    })
  }
  await ConnectorTurnEvents.settled()
  const restarted = new ConnectorTurnEvents(h.userDataPath, 'ada')
  const release = Array.from({ length: 199 }, (_, index) =>
    restarted.reservePrepared(`reserved-${index}`)
  )
  expect(release.every(Boolean)).toBe(true)
  expect(restarted.reservePrepared('overflow')).toBeNull()
  release.forEach((free) => free?.())
  h.fake.presentedEventStatus = undefined
  h.fake.features = [
    CONNECTOR_SLACK_PRESENTATION_TEXT_FEATURE,
    CONNECTOR_SLACK_PRESENTATION_TURN_END_FEATURE
  ]
  const second = h.startClient(fakeSeam(), restarted)
  onTestFinished(() => second.client.stop())
  await settle()
  expect(h.fake.events.filter((event) => isRecord(event) && event.presentation)).toEqual([
    expect.objectContaining({
      turnId: preparedEnd.turnId,
      conversation: preparedEnd.conversation,
      lastAssistantMessage: slackAnswerText(typedAnswer),
      presentation: typedAnswer
    })
  ])
  return { beforeIdle, afterIdle }
}
