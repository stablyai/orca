import { describe, expect, it } from 'vitest'
import { readAgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import { AgentJournalRenderItemSchema } from '../../shared/agent-session/journal/agent-session-journal-schemas'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import { storedItem } from '../native-chat/agent-session-journal/durable-rows/journal-storage-schema'
import {
  botItemOwnerOfMail,
  projectBotItemOwnerHistory,
  projectBotItemOwnerQueuePublication,
  projectBotItemOwnerSubscribeEvent,
  type BotItemOwnerProjectionDeps
} from './bot-item-owner-projection'
import type { AgentSessionHistoryResult } from '../../shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'

function makeMessageRow(overrides: Partial<MessageRow>): MessageRow {
  return {
    id: 'msg_item_e10',
    run_id: 'run_1',
    delivery_contract: 'current_delivery',
    from_handle: BOT_ITEM_MAIL_SENDER,
    to_handle: 'orca_session_id:sess-1',
    subject: 'Your owner updated (item 42 "Check retry wording")',
    body: 'Use "Try again".',
    type: 'status',
    priority: 'normal',
    thread_id: null,
    payload: JSON.stringify({ botItems: [{ uid: 'item-1', number: 42, eventId: 'e10', kind: 'commented' }] }),
    sender_pane_key: null,
    answer_sender_snapshot: null,
    reply_to: null,
    read: 0,
    created_at: '2026-11-29T00:00:00Z',
    delivered_at: null,
    ...overrides
  }
}

function makeDeps(options: {
  ownerByUid: Record<string, string>
  bots: { id: string; name: string }[]
  messages?: Record<string, MessageRow>
}): BotItemOwnerProjectionDeps {
  return {
    existingStore: async () => ({
      ownerBotIds: async (uids) =>
        Object.fromEntries(
          uids.flatMap((uid) => (options.ownerByUid[uid] ? [[uid, options.ownerByUid[uid]!]] : []))
        )
    }),
    bots: () => options.bots,
    getOrchestrationDb: () => ({
      getMessageById: (id) => options.messages?.[id] ?? null
    })
  }
}

function makeQueuedItemMail(messageId: string, itemOwner?: { botId: string; name: string }): AgentSessionQueuedMessage {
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
  by: 'owner' | 'bot' | 'other-agent',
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
        { uid, number: 38, title: 'Review empty state', status: 'in_progress', event: 'status', from: 'needs_you', to: 'in_progress' }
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
        { party: { address: BOT_ITEM_MAIL_SENDER, terminalHandle: null, orcaSessionId: null }, name: null }
      ],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'orca_session_id:sess-1',
        dispatchId: null,
        messages: [{ messageId: 'msg_item_e1', runId: 'run_1', from: BOT_ITEM_MAIL_SENDER }],
        itemOwner: { botId: 'bot-review', name: '  Review\nBot  ' }
      }
    })
    expect(source?.orchestration?.message === 'mail-notice' && source.orchestration.itemOwner).toEqual({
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
    expect(storedItem.safeParse(note).success).toBe(true)
  })

  it('resolves single common owner at admission and refuses mixed, missing, or non-item mail', async () => {
    const deps = makeDeps({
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

  it('recovers legacy queued item mail and legacy owner notes on read without mutating or guessing', async () => {
    const row = makeMessageRow({ id: 'msg_item_e10' })
    const missingRow = makeMessageRow({
      id: 'msg_item_e11',
      payload: JSON.stringify({ botItems: [{ uid: 'item-deleted' }] })
    })
    const deps = makeDeps({
      ownerByUid: { 'item-1': 'bot-review' },
      bots: [{ id: 'bot-review', name: 'Review Bot' }],
      messages: { msg_item_e10: row, msg_item_e11: missingRow }
    })

    const legacyCard = makeQueuedItemMail('msg_item_e10')
    const unrecoverableCard = makeQueuedItemMail('msg_item_e11')
    const legacyOwnerNote = makeItemNote('item-1', 'owner')
    const selfBotNote = makeItemNote('item-1', 'bot')
    const history: AgentSessionHistoryResult = {
      ok: true,
      page: {
        items: [legacyOwnerNote, selfBotNote],
        queuedMessages: [legacyCard, unrecoverableCard],
        submissions: [],
        hasMore: false,
        cursor: { epoch: 1, sequence: 1 }
      }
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

    const projectedOwnerNote = projected.page.items[0]!.body
    const projectedBotNote = projected.page.items[1]!.body
    expect(projectedOwnerNote.kind === 'bot-item-note' ? projectedOwnerNote.owner : null).toEqual({
      botId: 'bot-review',
      name: 'Review Bot'
    })
    expect(projectedBotNote.kind === 'bot-item-note' ? projectedBotNote.owner : 'unexpected').toBeUndefined()

    // Already-attributed records take the zero-allocation fast path.
    const pub = {
      queuedMessages: [makeQueuedItemMail('msg_item_e10', { botId: 'bot-review', name: 'Review Bot' })],
      queuePause: null,
      nextQueuedMessageId: null
    }
    expect(await projectBotItemOwnerQueuePublication(pub, deps)).toBe(pub)

    const batch = {
      type: 'batch' as const,
      items: [makeItemNote('item-1', 'owner', { botId: 'bot-review', name: 'Review Bot' })],
      cursor: { epoch: 1, sequence: 2 }
    }
    expect(await projectBotItemOwnerSubscribeEvent(batch, deps)).toBe(batch)
  })
})
