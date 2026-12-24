// Drives the real Lark service against FakeLarkServer as a chat would: messages in, turn events out.
import { vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../../shared/agent-session/journal/journal-connector-reply'
import type { ConversationEvent } from '../../external-conversations/external-conversation-events'
import { LarkHostService } from '../lark-host-service'
import { LarkApiError } from '../lark-http-transport'
import { LarkRestClient } from '../lark-rest-client'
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
/** A chat's turn as a new watch finds it. */
type Running = { externalId: string; turnId: number | null; answers: readonly string[] }
type Fill = { outcome: string; prose?: string; failure?: object }

const STOP = '"action":"stop"'
const settle = () => new Promise((resolve) => setTimeout(resolve, 15))

export async function createTurnWorld(tracker: TopicHarnessTracker) {
  const h = await createTopicHarness(tracker)
  const { server, fake, outbox, stateStore } = h
  h.service.stop()
  const faults: ('lost' | 'failed' | Promise<void>)[] = []
  Object.assign(h.scoutCfg, { replyFaults: faults, replyFaultsFor: /^[0-9a-f]{8}-/ })
  let clock = 1_800_000_000_000
  let watched: Running[] = []
  const watch = fake.seam.watch.bind(fake.seam)
  const seam = Object.assign(Object.create(fake.seam), fake.seam, {
    watch: (host: Parameters<typeof watch>[0], listener: Parameters<typeof watch>[1]) => {
      const release = watch(host, listener)
      const conversations = watched.map(({ externalId, turnId, answers }) => ({
        conversation: { source: 'lark', externalId },
        answers,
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

  /** One topic the assistant was asked in before, or a direct chat with it. */
  function topic(name: string, direct = false) {
    const threadId = `omt_${name}`
    const place = direct ? `oc_dm_${name}` : threadId
    const externalId = larkConversationExternalId(APP_SCOUT, place)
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
    // The requests each turn opened with, and those it was found to answer once it ended.
    const opened = new Map<number, readonly string[]>()
    const answered = new Map<number, readonly string[]>()
    let latest = 0
    const here = (op: { kind: string; targetId?: string }) =>
      direct
        ? op.kind === 'send' && op.targetId === place
        : op.kind === 'reply' && op.targetId === rootId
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
      if (direct) {
        event.sender = Object.assign({}, event.sender, { sender_id: { open_id: 'ou_owner_ada' } })
        event.message = Object.assign({}, event.message, {
          chat_id: place,
          chat_type: 'p2p',
          thread_id: undefined,
          root_id: undefined
        })
      }
      if (!mention) {
        event.message = Object.assign({}, event.message, { mentions: [] })
      }
      await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', event)
      await vi.waitFor(() => {
        const taken = direct
          ? fake.turns.some((turn) => turn.deliveryId === id)
          : stateStore.findThread(APP_SCOUT, { threadId })?.lastHandledCreateTime === createTime
        if (!taken) {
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
        .filter((op) => here(op) && op.content?.includes(STOP))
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
      answered.set(turnStartedAt, ids)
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
      /** Without `answers`, the last turn told again under a new date. */
      start: (at: number, answers = opened.get(latest) ?? [], deliveryId = answers[0]) => {
        latest = at
        opened.set(at, answers)
        rows()
          .filter((row) => row.cut && answers.includes(row.deliveryId))
          .forEach((row) => (row.claimMessageId = `continue_${at}`))
        emit({ kind: 'turn-started', at, answers, deliveryId })
      },
      running: (): Running => ({ externalId, turnId: latest, answers: opened.get(latest) ?? [] }),
      step: (turnId: number, text: string, command?: true) =>
        emit({ kind: 'activity', turnId, text, command, answers: opened.get(turnId) }),
      ask: (promptId: string) =>
        emit({
          kind: 'prompt',
          answers: opened.get(latest),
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
          answers: answered.get(turnId) ?? opened.get(turnId),
          at: turnId + 1,
          stopReason: 'success',
          stateOnly: true,
          ...more
        }),
      pause: (ids: string[]) => {
        answered.set(latest, ids)
        for (const row of rows().filter((r) => ids.includes(r.deliveryId))) {
          delete row.claimMessageId
          row.cut = { turnId: 'item_1', kind: 'usage_limit' }
        }
      },
      stop: (openMessageId: string, turnId?: number) =>
        service.bridge.cancelConversation(APP_SCOUT, externalId, openMessageId, turnId),
      ops: () =>
        server.ops.filter((op) => here(op) || cards().some((card) => card.id === op.messageId)),
      replies: (words: string) =>
        server.ops.filter((op) => here(op) && op.content?.includes(words)).length
    }
  }

  return {
    server,
    outbox,
    seam,
    cancel,
    topic,
    settle,
    /** Lark refuses every reply from here on. */
    refuse: () =>
      vi
        .spyOn(LarkRestClient.prototype, 'replyMessage')
        .mockRejectedValue(
          new LarkApiError({ httpStatus: 400, code: 230002, apiMessage: 'left', path: '/reply' })
        ),
    wake: () => service.repliesFilled(),
    /** The account signs out and in again; `running` are the turns its new watch finds. */
    signOut: (running: Running[]) => {
      service.bridge.clearApp(APP_SCOUT)
      watched = running
      service.bridge.startWatching(true)
    },
    /** Another app connects: the watch starts afresh while the turns go on. */
    rewatch: (running: Running[]) => {
      watched = running
      service.bridge.startWatching(true)
    },
    /** Faults for the next cards posted at a turn's first step. */
    faults,
    /** The app connects again; `running` are the turns its new watch finds under way. */
    restart: async (running: Running[]) => {
      service.stop()
      watched = running
      service = await connect()
    }
  }
}
