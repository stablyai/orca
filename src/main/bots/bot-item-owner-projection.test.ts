import { describe, expect, it } from 'vitest'
import { readAgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import { AgentJournalRenderItemSchema } from '../../shared/agent-session/journal/agent-session-journal-schemas'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import { botItemMailPayloadUids } from '../../shared/bots/bot-item-owner'
import { storedItem } from '../native-chat/agent-session-journal/durable-rows/journal-storage-schema'
import { queuedMessageUpdateDecision } from '../native-chat/agent-session-journal/queued-messages/queued-message-update'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  botItemOwnerOfMail,
  projectBotItemOwnerHistory,
  projectBotItemOwnerQueuePublication,
  projectBotItemOwnerSubscribeEvent,
  resolveLegacyItemMailOwner,
  type BotItemOwnerProjectionDeps
} from './bot-item-owner-projection'
import type {
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'

function makeMessageRow(overrides: Partial<MessageRow>): MessageRow {
  return {
    id: 'msg_item_e10',
    run_id: 'run_1',
    sequence: 1,
    delivery_contract: 'current_delivery',
    whole_offer_operation_id: null,
    from_handle: BOT_ITEM_MAIL_SENDER,
    to_handle: 'orca_session_id:sess-1',
    subject: 'Your owner updated (item 42 "Check retry wording")',
    body: 'Use "Try again".',
    type: 'status',
    priority: 'normal',
    thread_id: null,
    payload: JSON.stringify({
      botItems: [{ uid: 'item-1', number: 42, eventId: 'e10', kind: 'commented' }]
    }),
    sender_pane_key: null,
    answer_sender_snapshot: null,
    reply_to: null,
    read: 0,
    created_at: '2026-11-29T00:00:00Z',
    delivered_at: null,
    ...overrides
  }
}

function makeHistoryPage(
  items: AgentJournalRenderItem[],
  queuedMessages?: AgentSessionQueuedMessage[]
): AgentSessionHistoryResult['page'] {
  const cursor = { epoch: '1', sequence: 1 }
  return {
    sessionId: 'sess-1',
    epoch: '1',
    direction: 'tail',
    items,
    removedItemIds: [],
    submissions: [],
    window: { oldest: cursor, newest: cursor, nextCursor: cursor },
    hasOlder: false,
    hasNewer: false,
    ...(queuedMessages !== undefined ? { queuedMessages } : {})
  }
}

function makeDeps(options: {
  ownerByUid: Record<string, string>
  bots: { id: string; name: string }[]
  messages?: Record<string, MessageRow>
}) {
  let mailReads = 0
  let ownerCalls = 0
  const store = {
    ownerBotIds: async (uids: readonly string[]) => {
      ownerCalls++
      return Object.fromEntries(
        uids.flatMap((uid) => (options.ownerByUid[uid] ? [[uid, options.ownerByUid[uid]!]] : []))
      )
    }
  }
  const getMessageById = (id: string) => options.messages?.[id] ?? null
  const dbKey = { getMessageById }
  const db = {
    key: dbKey,
    readMessageUids: async (ids: readonly string[]) => {
      mailReads += ids.length
      return Object.fromEntries(
        ids.flatMap((id) => {
          const row = options.messages?.[id]
          return row && row.from_handle === BOT_ITEM_MAIL_SENDER
            ? [[id, botItemMailPayloadUids(row.payload)]]
            : []
        })
      )
    }
  }
  const deps: BotItemOwnerProjectionDeps = {
    existingStore: async () => store,
    bots: () => options.bots,
    getOrchestrationDb: () => db
  }
  return { deps, counts: () => ({ mailReads, ownerCalls }) }
}

function makeQueuedItemMail(
  messageId: string,
  itemOwner?: { botId: string; name: string }
): AgentSessionQueuedMessage {
  return {
    messageId: `q-${messageId}`,
    position: 0,
    state: 'waiting',
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Your owner updated' }],
      from: {
        kind: 'agent',
        senders: [
          {
            party: { address: BOT_ITEM_MAIL_SENDER, terminalHandle: null, orcaSessionId: null },
            name: null
          }
        ],
        orchestration: {
          message: 'mail-notice',
          mailbox: 'orca_session_id:sess-1',
          dispatchId: null,
          messages: [{ messageId, runId: 'run_1', from: BOT_ITEM_MAIL_SENDER }],
          ...(itemOwner ? { itemOwner } : {})
        }
      }
    }
  }
}

function makeItemNote(
  uid: string,
  by: 'owner' | 'bot' | 'other-agent' | 'other-chat',
  owner?: { botId: string; name: string }
): AgentJournalRenderItem {
  return {
    itemId: `note-${uid}`,
    revision: 1,
    sequence: 1,
    observedAt: 1000,
    body: {
      kind: 'bot-item-note',
      noteId: `m-${uid}`,
      by,
      entries: [
        {
          uid,
          number: 38,
          title: 'Review empty state',
          status: 'working',
          event: 'status',
          from: 'needs_you',
          to: 'working'
        }
      ],
      ...(owner ? { owner } : {})
    }
  }
}

describe('bot item owner codecs and projections', () => {
  it('round-trips itemOwner and note owner through shared and durable schemas and salvages invalid values', () => {
    const source = readAgentMessageSource({
      kind: 'agent',
      senders: [
        {
          party: { address: BOT_ITEM_MAIL_SENDER, terminalHandle: null, orcaSessionId: null },
          name: null
        }
      ],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'orca_session_id:sess-1',
        dispatchId: null,
        messages: [{ messageId: 'msg_item_e1', runId: 'run_1', from: BOT_ITEM_MAIL_SENDER }],
        itemOwner: { botId: 'bot-review', name: '  Review\nBot  ' }
      }
    })
    expect(
      source?.orchestration?.message === 'mail-notice' && source.orchestration.itemOwner
    ).toEqual({
      botId: 'bot-review',
      name: 'Review Bot'
    })

    const salvagedSource = readAgentMessageSource({
      kind: 'agent',
      senders: [],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'orca_session_id:sess-1',
        dispatchId: null,
        messages: [{ messageId: 'msg_item_e1', runId: 'run_1', from: BOT_ITEM_MAIL_SENDER }],
        itemOwner: { botId: '', name: '   ' }
      }
    })
    expect(salvagedSource?.kind).toBe('agent')
    expect(
      salvagedSource?.orchestration?.message === 'mail-notice'
        ? salvagedSource.orchestration.itemOwner
        : 'unexpected'
    ).toBeUndefined()

    const note = makeItemNote('item-1', 'owner', { botId: 'bot-review', name: 'Review Bot' })
    const parsedWire = AgentJournalRenderItemSchema.parse(note)
    expect(parsedWire.body.kind === 'bot-item-note' ? parsedWire.body.owner : null).toEqual({
      botId: 'bot-review',
      name: 'Review Bot'
    })
    const parsedStored = storedItem.parse(note)
    expect(parsedStored.body.kind === 'bot-item-note' ? parsedStored.body.owner : null).toEqual({
      botId: 'bot-review',
      name: 'Review Bot'
    })
  })

  it('resolves single common owner at admission and refuses mixed, missing, or non-item mail', async () => {
    const { deps } = makeDeps({
      ownerByUid: { 'item-1': 'bot-review', 'item-2': 'bot-review', 'item-3': 'bot-other' },
      bots: [
        { id: 'bot-review', name: 'Review Bot' },
        { id: 'bot-other', name: 'Other Bot' }
      ]
    })
    const resolve = botItemOwnerOfMail(deps)

    await expect(resolve(makeMessageRow({}))).resolves.toEqual({
      botId: 'bot-review',
      name: 'Review Bot'
    })
    await expect(
      resolve(
        makeMessageRow({
          payload: JSON.stringify({ botItems: [{ uid: 'item-1' }, { uid: 'item-3' }] })
        })
      )
    ).resolves.toBeNull()
    await expect(
      resolve(
        makeMessageRow({
          payload: JSON.stringify({ botItems: [{ uid: 'item-1' }, { uid: 'item-missing' }] })
        })
      )
    ).resolves.toBeNull()
    await expect(
      resolve(makeMessageRow({ id: 'msg_ordinary_1', from_handle: 'orca_session_id:other' }))
    ).resolves.toBeNull()
  })

  it('recovers legacy queued item mail and legacy notes on read, caches immutable lookups, and advances past batch cap', async () => {
    const messages: Record<string, MessageRow> = {}
    const ownerByUid: Record<string, string> = { 'item-1': 'bot-review' }
    const cards: AgentSessionQueuedMessage[] = []
    for (let i = 0; i < 101; i++) {
      const id = `msg_item_e${i}`
      const uid = `item-q-${i}`
      messages[id] = makeMessageRow({
        id,
        payload: JSON.stringify({
          botItems: [{ uid, number: i, eventId: `e${i}`, kind: 'commented' }]
        })
      })
      ownerByUid[uid] = 'bot-review'
      cards.push(makeQueuedItemMail(id))
    }
    messages['msg_item_missing'] = makeMessageRow({
      id: 'msg_item_missing',
      payload: JSON.stringify({ botItems: [{ uid: 'item-deleted' }] })
    })
    const { deps, counts } = makeDeps({
      ownerByUid,
      bots: [{ id: 'bot-review', name: 'Review Bot' }],
      messages
    })

    const legacyOwnerNote = makeItemNote('item-1', 'owner')
    const selfBotNote = makeItemNote('item-1', 'bot')
    const history: AgentSessionHistoryResult = {
      ok: true,
      page: makeHistoryPage(
        [legacyOwnerNote, selfBotNote],
        [cards[0]!, makeQueuedItemMail('msg_item_missing')]
      )
    }

    const projected = await projectBotItemOwnerHistory(history, deps)
    const firstCardFrom = projected.page.queuedMessages?.[0]?.body.from
    const secondCardFrom = projected.page.queuedMessages?.[1]?.body.from
    expect(
      firstCardFrom?.orchestration?.message === 'mail-notice'
        ? firstCardFrom.orchestration.itemOwner
        : null
    ).toEqual({ botId: 'bot-review', name: 'Review Bot' })
    expect(
      secondCardFrom?.orchestration?.message === 'mail-notice'
        ? secondCardFrom.orchestration.itemOwner
        : 'unexpected'
    ).toBeUndefined()
    expect(
      projected.page.items[0]!.body.kind === 'bot-item-note'
        ? projected.page.items[0]!.body.owner
        : null
    ).toEqual({ botId: 'bot-review', name: 'Review Bot' })
    expect(
      projected.page.items[1]!.body.kind === 'bot-item-note'
        ? projected.page.items[1]!.body.owner
        : 'unexpected'
    ).toBeUndefined()

    // Second pass over the same unresolvable/resolved records uses cache with zero extra DB reads.
    const afterFirst = counts()
    await projectBotItemOwnerHistory(history, deps)
    expect(counts()).toEqual(afterFirst)

    // Batch subscribe event uses event.batch.items.
    const legacyBatch: AgentSessionSubscribeEvent = {
      type: 'batch',
      sessionId: 'sess-1',
      fence: 1,
      batch: {
        items: [makeItemNote('item-1', 'other-chat')],
        removedItemIds: [],
        submissions: [],
        cursor: { epoch: '1', sequence: 2 }
      }
    }
    const projectedBatch = await projectBotItemOwnerSubscribeEvent(legacyBatch, deps)
    expect(
      projectedBatch.type === 'batch' &&
        projectedBatch.batch.items[0]?.body.kind === 'bot-item-note'
        ? projectedBatch.batch.items[0].body.owner
        : null
    ).toEqual({ botId: 'bot-review', name: 'Review Bot' })

    // >100 legacy queued cards all resolve on the first publication without stranding #101.
    const pub = { queuedMessages: cards, queuePause: null, nextQueuedMessageId: null }
    const firstPub = await projectBotItemOwnerQueuePublication(pub, deps, 'sess-101')
    const lastFrom = firstPub.queuedMessages[100]?.body.from
    expect(
      lastFrom?.orchestration?.message === 'mail-notice' ? lastFrom.orchestration.itemOwner : null
    ).toEqual({ botId: 'bot-review', name: 'Review Bot' })
  })

  it('preserves itemOwner when saving a human edit to a new or legacy queued item-mail card', async () => {
    const card = makeQueuedItemMail('msg_item_e10', { botId: 'bot-review', name: 'Review Bot' })
    const fingerprint = agentSessionSendBodyFingerprint('sess-1', card.body)
    const decision = queuedMessageUpdateDecision(
      {
        messageId: card.messageId,
        position: 0,
        body: card.body,
        fingerprint,
        state: 'returned',
        deliveryMode: 'queue',
        unattended: false,
        holdReason: null,
        returnedReason: 'failed',
        returnedRejection: null,
        consumedAs: null,
        queuedAt: null
      },
      'sess-1',
      {
        messageId: card.messageId,
        expectedBodyFingerprint: fingerprint,
        text: 'Edited answer text'
      }
    )
    expect(decision.status).toBe('ready')
    if (decision.status === 'ready') {
      expect(decision.body.from).toBeUndefined()
      expect(decision.body.itemOwner).toEqual({ botId: 'bot-review', name: 'Review Bot' })
      const { itemOwner: _stripped, ...withoutOwner } = decision.body
      expect(decision.fingerprint).toBe(agentSessionSendBodyFingerprint('sess-1', withoutOwner))
      expect(decision.fingerprint).toBe(agentSessionSendBodyFingerprint('sess-1', decision.body))
    }

    // Legacy card without stored itemOwner recovers owner on edit and keeps fingerprint invariant.
    const legacyCard = makeQueuedItemMail('msg_item_e10')
    const { deps } = makeDeps({
      ownerByUid: { 'item-1': 'bot-review' },
      bots: [{ id: 'bot-review', name: 'Review Bot' }],
      messages: { msg_item_e10: makeMessageRow({ id: 'msg_item_e10' }) }
    })
    const recovered = await resolveLegacyItemMailOwner(legacyCard.body.from, deps)
    expect(recovered).toEqual({ botId: 'bot-review', name: 'Review Bot' })
    const legacyFp = agentSessionSendBodyFingerprint('sess-1', legacyCard.body)
    const legacyDecision = queuedMessageUpdateDecision(
      {
        messageId: legacyCard.messageId,
        position: 0,
        body: legacyCard.body,
        fingerprint: legacyFp,
        state: 'returned',
        deliveryMode: 'queue',
        unattended: false,
        holdReason: null,
        returnedReason: 'failed',
        returnedRejection: null,
        consumedAs: null,
        queuedAt: null
      },
      'sess-1',
      {
        messageId: legacyCard.messageId,
        expectedBodyFingerprint: legacyFp,
        text: 'Edited legacy answer',
        itemOwner: recovered ?? undefined
      }
    )
    expect(legacyDecision.status).toBe('ready')
    if (legacyDecision.status === 'ready') {
      expect(legacyDecision.body.itemOwner).toEqual({ botId: 'bot-review', name: 'Review Bot' })
      expect(legacyDecision.fingerprint).toBe(
        agentSessionSendBodyFingerprint('sess-1', legacyDecision.body)
      )
    }
  })

  it('handles reset events, coalesces concurrent cold misses, skips catalog on absent owners, and honors abort', async () => {
    let botListReads = 0
    let ownerCalls = 0
    let releaseLookup!: () => void
    const lookupGate = new Promise<void>((resolve) => {
      releaseLookup = resolve
    })
    const store = {
      ownerBotIds: async (uids: readonly string[]) => {
        ownerCalls++
        if (ownerCalls === 1) {
          await lookupGate
        }
        return Object.fromEntries(
          uids.flatMap((uid) => (uid === 'item-coalesce' ? [[uid, 'bot-review']] : []))
        )
      }
    }
    const getMessageById = () => makeMessageRow({ id: 'msg_item_e99' })
    const dbKey = { getMessageById }
    const deps: BotItemOwnerProjectionDeps = {
      existingStore: async () => store,
      bots: () => {
        botListReads++
        return [{ id: 'bot-review', name: 'Review Bot' }]
      },
      getOrchestrationDb: () => ({
        key: dbKey,
        readMessageUids: async (ids) =>
          Object.fromEntries(
            ids.map((id) => [id, botItemMailPayloadUids(makeMessageRow({ id }).payload)])
          )
      })
    }

    const resetEvent: Extract<AgentSessionSubscribeEvent, { type: 'reset' }> = {
      type: 'reset',
      sessionId: 'sess-1',
      fence: 1,
      reset: 'journal_gap',
      page: makeHistoryPage([makeItemNote('item-coalesce', 'owner')])
    }
    const pendingCoalesced = Promise.all([
      projectBotItemOwnerSubscribeEvent(resetEvent, deps),
      projectBotItemOwnerSubscribeEvent(resetEvent, deps),
      projectBotItemOwnerSubscribeEvent(resetEvent, deps)
    ])
    releaseLookup()
    const [r1, r2, r3] = await pendingCoalesced
    expect(ownerCalls).toBe(1)
    for (const projected of [r1, r2, r3]) {
      expect(
        projected.type === 'reset' && projected.page.items[0]?.body.kind === 'bot-item-note'
          ? projected.page.items[0].body.owner
          : null
      ).toEqual({ botId: 'bot-review', name: 'Review Bot' })
    }

    // Absent owners never trigger bot catalog reads.
    const absentBefore = botListReads
    const absentEvent: AgentSessionSubscribeEvent = {
      ...resetEvent,
      page: makeHistoryPage([makeItemNote('item-absent', 'owner')])
    }
    await projectBotItemOwnerSubscribeEvent(absentEvent, deps)
    expect(botListReads).toBe(absentBefore)

    // Aborted subscriber skips lookup completely.
    const abort = new AbortController()
    abort.abort()
    const callsBeforeAbort = ownerCalls
    await projectBotItemOwnerSubscribeEvent(
      {
        ...resetEvent,
        page: makeHistoryPage([makeItemNote('item-aborted', 'owner')])
      },
      deps,
      abort.signal
    )
    expect(ownerCalls).toBe(callsBeforeAbort)
  })

  it('memoizes resolved legacy queues per session across fresh rows >2000 fleet records and stops work when aborted during store open', async () => {
    const messages: Record<string, MessageRow> = {}
    const ownerByUid: Record<string, string> = {}
    const makeChatQueue = (chat: number): AgentSessionQueuedMessage[] => {
      const queue: AgentSessionQueuedMessage[] = []
      for (let i = 0; i < 25; i++) {
        const id = `msg_item_fleet_${chat}_${i}`
        const uid = `uid_fleet_${chat}_${i}`
        messages[id] = makeMessageRow({
          id,
          payload: JSON.stringify({
            botItems: [{ uid, number: i, eventId: id, kind: 'commented' }]
          })
        })
        ownerByUid[uid] = 'bot-review'
        queue.push(makeQueuedItemMail(id))
      }
      return queue
    }
    for (let chat = 0; chat < 100; chat++) {
      makeChatQueue(chat)
    }
    const { deps } = makeDeps({
      ownerByUid,
      bots: [{ id: 'bot-review', name: 'Review Bot' }],
      messages
    })

    // Warm up all 100 chats (2,500 legacy cards, exceeding the 2,000 global LRU).
    for (let chat = 0; chat < 100; chat++) {
      await projectBotItemOwnerQueuePublication(
        { queuedMessages: makeChatQueue(chat), queuePause: null, nextQueuedMessageId: null },
        deps,
        `sess-fleet-${chat}`
      )
    }
    // Subsequent cycles with freshly deserialized card objects still resolve the owning bot for all 100 chats.
    for (let chat = 0; chat < 100; chat++) {
      const projected = await projectBotItemOwnerQueuePublication(
        { queuedMessages: makeChatQueue(chat), queuePause: null, nextQueuedMessageId: null },
        deps,
        `sess-fleet-${chat}`
      )
      const firstFrom = projected.queuedMessages[0]?.body.from
      expect(
        firstFrom?.orchestration?.message === 'mail-notice'
          ? firstFrom.orchestration.itemOwner
          : null
      ).toEqual({ botId: 'bot-review', name: 'Review Bot' })
    }

    // Draining a legacy queue prunes its session memo; ordinary empty queues never touch the DB.
    let dbLookups = 0
    const ordinaryDeps: BotItemOwnerProjectionDeps = {
      ...deps,
      getOrchestrationDb: () => {
        dbLookups++
        return deps.getOrchestrationDb()
      }
    }
    await projectBotItemOwnerQueuePublication(
      { queuedMessages: [], queuePause: null, nextQueuedMessageId: null },
      ordinaryDeps,
      'sess-ordinary-never-legacy'
    )
    expect(dbLookups).toBe(0)
    // Draining sess-fleet-0 deletes its memo (and touches DB once); a second drain is a no-op (0 DB lookups).
    await projectBotItemOwnerQueuePublication(
      { queuedMessages: [], queuePause: null, nextQueuedMessageId: null },
      ordinaryDeps,
      'sess-fleet-0'
    )
    expect(dbLookups).toBe(1)
    await projectBotItemOwnerQueuePublication(
      { queuedMessages: [], queuePause: null, nextQueuedMessageId: null },
      ordinaryDeps,
      'sess-fleet-0'
    )
    expect(dbLookups).toBe(1)

    // Transient worker errors are not negative-cached; a subsequent retry resolves cleanly.
    let flakyAttempts = 0
    const flakyStore = {
      ownerBotIds: async (uids: readonly string[]) => {
        flakyAttempts++
        if (flakyAttempts === 1) {
          throw new Error('transient worker timeout')
        }
        return Object.fromEntries(uids.map((uid) => [uid, 'bot-review']))
      }
    }
    const flakyDeps: BotItemOwnerProjectionDeps = {
      existingStore: async () => flakyStore,
      bots: () => [{ id: 'bot-review', name: 'Review Bot' }],
      getOrchestrationDb: () => null
    }
    const flakyEvent: AgentSessionSubscribeEvent = {
      type: 'reset',
      sessionId: 'sess-flaky',
      fence: 1,
      reset: 'journal_gap',
      page: makeHistoryPage([makeItemNote('item-flaky', 'owner')])
    }
    const firstTry = await projectBotItemOwnerSubscribeEvent(flakyEvent, flakyDeps)
    expect(
      firstTry.type === 'reset' && firstTry.page.items[0]?.body.kind === 'bot-item-note'
        ? firstTry.page.items[0].body.owner
        : 'unexpected'
    ).toBeUndefined()
    const secondTry = await projectBotItemOwnerSubscribeEvent(flakyEvent, flakyDeps)
    expect(
      secondTry.type === 'reset' && secondTry.page.items[0]?.body.kind === 'bot-item-note'
        ? secondTry.page.items[0].body.owner
        : null
    ).toEqual({ botId: 'bot-review', name: 'Review Bot' })

    // Aborting while existingStore() is pending prevents ownerBotIds from being admitted.
    let resolveStore!: (value: {
      ownerBotIds: (uids: readonly string[]) => Promise<Record<string, string>>
    }) => void
    let lateOwnerCalls = 0
    const slowDeps: BotItemOwnerProjectionDeps = {
      existingStore: () =>
        new Promise((resolve) => {
          resolveStore = resolve
        }),
      bots: () => [{ id: 'bot-review', name: 'Review Bot' }],
      getOrchestrationDb: () => null
    }
    const controller = new AbortController()
    const pending = projectBotItemOwnerSubscribeEvent(
      {
        type: 'reset',
        sessionId: 'sess-slow',
        fence: 1,
        reset: 'journal_gap',
        page: makeHistoryPage([makeItemNote('item-slow', 'owner')])
      },
      slowDeps,
      controller.signal
    )
    controller.abort()
    resolveStore({
      ownerBotIds: async () => {
        lateOwnerCalls++
        return { 'item-slow': 'bot-review' }
      }
    })
    await pending
    expect(lateOwnerCalls).toBe(0)
  })

  it('starts a fresh queue projection when a new viewer arrives after the previous waiter aborted before settlement', async () => {
    let releaseFirstMail!: () => void
    const firstMailGate = new Promise<void>((resolve) => {
      releaseFirstMail = resolve
    })
    let mailReads = 0
    const dbKey = { getMessageById: () => makeMessageRow({ id: 'msg_item_race' }) }
    const bots = [{ id: 'bot-review', name: 'Review Bot' }]
    const deps: BotItemOwnerProjectionDeps = {
      existingStore: async () => ({
        ownerBotIds: async (uids) => Object.fromEntries(uids.map((uid) => [uid, 'bot-review']))
      }),
      bots: () => bots,
      getOrchestrationDb: () => ({
        key: dbKey,
        readMessageUids: async (ids) => {
          mailReads++
          if (mailReads === 1) {
            await firstMailGate
          }
          return Object.fromEntries(ids.map((id) => [id, ['item-race']]))
        }
      })
    }

    const pub = {
      queuedMessages: [makeQueuedItemMail('msg_item_race')],
      queuePause: null,
      nextQueuedMessageId: null
    }
    const viewer1Abort = new AbortController()
    const viewer1Promise = projectBotItemOwnerQueuePublication(
      pub,
      deps,
      'sess-race',
      viewer1Abort.signal
    )
    // Abort viewer 1 while the first mail read is still unsettled.
    viewer1Abort.abort()
    await viewer1Promise

    // Viewer 2 arrives before viewer 1's compute settles: must start a fresh lookup and receive itemOwner.
    const viewer2Promise = projectBotItemOwnerQueuePublication(pub, deps, 'sess-race')
    releaseFirstMail()
    const viewer2Result = await viewer2Promise
    const viewer2From = viewer2Result.queuedMessages[0]?.body.from
    expect(
      viewer2From?.orchestration?.message === 'mail-notice'
        ? viewer2From.orchestration.itemOwner
        : null
    ).toEqual({ botId: 'bot-review', name: 'Review Bot' })
  })
})
