// Drives the real Lark service against FakeLarkServer as a chat would: messages in, turn events out.
import { vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../../shared/agent-session/journal/journal-connector-reply'
import type { ConversationEvent } from '../../external-conversations/external-conversation-events'
import { LarkHostService } from '../lark-host-service'
import { larkConversationExternalId, larkReplyAccount } from '../lark-message-text'
import {
  APP_SCOUT,
  createTopicHarness,
  topicMentionEvent,
  type TopicHarnessTracker
} from './lark-topic-test-harness'

export type Card = {
  id: string
  turnId?: string
  shown: string
  working: boolean
  deleted: boolean
}
type Fill = { outcome: string; prose?: string; failure?: object }

const STOP = '"action":"stop"'
const settle = () => new Promise((resolve) => setTimeout(resolve, 15))

export async function createTurnWorld(tracker: TopicHarnessTracker) {
  const h = await createTopicHarness(tracker)
  const { server, fake, outbox, stateStore } = h
  h.service.stop()
  const faults: ('lost' | Promise<void>)[] = []
  Object.assign(h.scoutCfg, { replyFaults: faults, replyFaultsFor: 'turn:' })
  let clock = 1_800_000_000_000
  let watched: { externalId: string; turnId: number }[] = []
  const watch = fake.seam.watch.bind(fake.seam)
  const seam = Object.assign(Object.create(fake.seam), fake.seam, {
    watch: (host: Parameters<typeof watch>[0], listener: Parameters<typeof watch>[1]) => {
      const release = watch(host, listener)
      const conversations = watched.map(({ externalId, turnId }) => ({
        conversation: { source: 'lark', externalId },
        turnId,
        prompt: null
      }))
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge reads only these fields
      listener({ kind: 'snapshot', conversations } as never)
      return release
    }
  })
  const cancel = vi.spyOn(seam, 'cancel')
  const connect = async () => {
    const service = new LarkHostService({
      userDataPath: h.dir,
      getBots: () => h.bots,
      seam: () => seam,
      host: () => ({}),
      replyJournal: () => outbox.journal,
      credentialStore: h.credStore,
      stateStore,
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      outboxRetryBaseMs: 10,
      // Past the progress throttle at every look, so each update goes out at once.
      now: () => (clock += 4_000)
    })
    tracker.services.push(service)
    const before = server.connectCounts.get(APP_SCOUT) ?? 0
    await service.start()
    await vi.waitFor(() => {
      if ((server.connectCounts.get(APP_SCOUT) ?? 0) <= before) {
        throw new Error('not connected')
      }
    })
    return service
  }
  let service = await connect()

  /** One topic the assistant was asked in before. */
  function topic(name: string) {
    const threadId = `omt_${name}`
    const externalId = larkConversationExternalId(APP_SCOUT, threadId)
    const conversation = { source: 'lark' as const, externalId }
    const rootId = `om_root_${name}`
    stateStore.upsertThread({
      appId: APP_SCOUT,
      threadId,
      rootMessageId: rootId,
      chatId: 'oc_topic_grp',
      botId: 'bot-scout',
      now: 1
    })
    fake.linked.add(externalId)
    let messages = 1_000
    const rows = () => outbox.rows.filter((r) => r.conversation.externalId === externalId)
    const send = async (id: string, mention = false) => {
      const createTime = `17000000${++messages}00`
      const event = topicMentionEvent({
        id,
        threadId,
        rootId,
        createTime,
        text: mention ? `@_user_1 ${id}` : id
      })
      if (!mention) {
        event.message = Object.assign({}, event.message, { mentions: [] })
      }
      await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', event)
      await vi.waitFor(() => {
        if (stateStore.findThread(APP_SCOUT, { threadId })?.lastHandledCreateTime !== createTime) {
          throw new Error(`${id} not taken`)
        }
      })
      outbox.rows.push({
        account: larkReplyAccount(APP_SCOUT),
        deliveryId: id,
        conversation,
        sessionId: `sess_${name}`,
        epoch: 'ep_1',
        messageId: `m_${id}`,
        queued: false
      })
    }
    const emit = (event: object) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service reads only the fields given
      fake.emit({ conversation, worktreeId: 'ws', paneKey: name, ...event } as ConversationEvent)
    const cards = (): Card[] =>
      server.ops
        .filter((op) => op.kind === 'reply' && op.targetId === rootId)
        .filter((op) => op.content?.includes(STOP))
        .map((op) => {
          const later = server.ops.filter((o) => o.messageId === op.messageId)
          const shown = later.findLast((o) => o.content)?.content ?? ''
          return {
            id: op.messageId!,
            turnId: /"turnId":"(\d+)"/.exec(op.content ?? '')?.[1],
            shown,
            working: shown.includes(STOP),
            deleted: later.some((o) => o.kind === 'delete')
          }
        })
    const answer = (ids: string[], result: Fill, turnStartedAt: number) => {
      for (const row of rows().filter((r) => ids.includes(r.deliveryId))) {
        delete row.cut
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a row's fill as the journal stores it
        row.fill = {
          answerDeliveryId: ids[0],
          filledAt: 1_700_000_002_000,
          turnStartedAt,
          ...result
        } as unknown as JournalConnectorReplyRow['fill']
      }
      service.repliesFilled()
    }
    return {
      externalId,
      rootId,
      send,
      emit,
      rows,
      cards,
      answer,
      start: (at: number, deliveryId?: string) => emit({ kind: 'turn-started', at, deliveryId }),
      step: (turnId: number, text: string) => emit({ kind: 'activity', turnId, text }),
      ask: (promptId: string) =>
        emit({
          kind: 'prompt',
          prompt: {
            kind: 'question',
            promptId,
            question: `Which colour, ${promptId}?`,
            options: [{ id: 'a', label: 'Blue' }]
          }
        }),
      ended: (turnId: number, more: object = {}) =>
        emit({
          kind: 'turn-ended',
          turnId,
          at: turnId + 1,
          stopReason: 'success',
          stateOnly: true,
          ...more
        }),
      pause: (ids: string[]) =>
        rows()
          .filter((r) => ids.includes(r.deliveryId))
          .forEach((r) => (r.cut = { turnId: 'item_1', kind: 'usage_limit' })),
      stop: (openMessageId: string, turnId?: number) =>
        service.bridge.cancelConversation(APP_SCOUT, externalId, openMessageId, turnId),
      ops: () =>
        server.ops.filter(
          (op) => op.targetId === rootId || cards().some((card) => card.id === op.messageId)
        ),
      replies: (words: string) =>
        server.ops.filter(
          (op) => op.kind === 'reply' && op.targetId === rootId && op.content?.includes(words)
        ).length
    }
  }

  return {
    server,
    outbox,
    cancel,
    topic,
    settle,
    /** Faults for the next cards posted at a turn's first step. */
    faults,
    /** The app connects again; `running` are the turns its new watch finds under way. */
    restart: async (running: { externalId: string; turnId: number }[]) => {
      service.stop()
      watched = running
      service = await connect()
    }
  }
}
