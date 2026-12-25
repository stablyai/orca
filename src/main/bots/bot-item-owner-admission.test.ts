import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import Database from '../sqlite/sync-database'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/items/bot-item-mail-sender'
import { BOT_ITEM_MAIL_ID_PREFIX } from '../../shared/bots/items/bot-item-note-runs'
import {
  botItemMailOwner,
  normalizeBotItemOwner,
  parseBotItemMailOwner,
  readBotItemOwner
} from '../../shared/bots/items/bot-item-owner'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { nativeChatMessageSenderFields } from '../../shared/native-chat-message-sender-fields'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  JOURNAL_DOMAIN_SCHEMA_VERSION,
  migrateJournalDomainSchema
} from '../native-chat/agent-session-journal/database/journal-domain-migrations'
import {
  insertJournalDomainQueueRow,
  journalDomainQueueRow,
  replaceJournalDomainQueueRow
} from '../native-chat/agent-session-journal/journal-domain-queue-rows'
import { writeJournalDomainCurrentItem } from '../native-chat/agent-session-journal/items/journal-domain-current-item'
import {
  placeJournalDomainDispatchItem,
  readJournalDomainDispatchItem
} from '../native-chat/agent-session-journal/dispatch/journal-domain-dispatch-placement'
import {
  readJournalDomainClientForms,
  readJournalDomainItemDetail
} from '../native-chat/agent-session-journal/items/journal-domain-item-presentation'
import { queuedMessageUpdateDecision } from '../native-chat/agent-session-journal/queued-messages/queued-message-update'
import type { QueuedMessageRow } from '../native-chat/agent-session-journal/queued-messages/queued-message-table'
import {
  storageVerdict,
  strictStorage
} from '../native-chat/agent-session-journal/durable-rows/journal-storage-strict'
import { boundedFrameItem } from '../native-chat/agent-session-wire/publication/history/agent-session-bounded-frame-item'
import {
  BOUNDED_FRAME_CONTENT_BUDGET_BYTES,
  measureHistoryItem
} from '../native-chat/agent-session-wire/publication/history/agent-session-history-page-bounds'
import { boundedQueuePublication } from '../native-chat/agent-session-wire/publication/subscribers/agent-session-bounded-queue'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import { botItemOwnerOfMail } from './bot-item-owner-admission'

function makeItemMailRow(
  id: string,
  payload: string | null,
  fromHandle = BOT_ITEM_MAIL_SENDER
): MessageRow {
  return {
    id,
    sequence: 1,
    run_id: 'run_unbound',
    delivery_contract: 'current_delivery',
    from_handle: fromHandle,
    to_handle: 'orca_session_id:s1',
    subject: 'Your owner commented',
    body: 'Use "Try again".',
    type: 'status',
    priority: 'normal',
    thread_id: null,
    payload,
    sender_pane_key: null,
    answer_sender_snapshot: null,
    reply_to: null,
    read: 0,
    delivered_at: null,
    created_at: '2026-11-30 12:00:00',
    whole_offer_operation_id: null
  }
}

describe('bot-item-owner admission & trust boundary', () => {
  it('reads authoritative persisted itemOwner synchronously, prefers live catalog name, and rejects non-item mail', () => {
    const resolve = botItemOwnerOfMail(() => [{ id: 'bot-1', name: 'Review Bot Live' }])
    const payload = JSON.stringify({
      botItems: [{ uid: 'item-1', number: 1, eventId: 'e1', kind: 'commented' }],
      itemOwner: { botId: 'bot-1', name: 'Review Bot Snapshot' }
    })

    expect(resolve(makeItemMailRow(`${BOT_ITEM_MAIL_ID_PREFIX}1`, payload))).toEqual({
      botId: 'bot-1',
      name: 'Review Bot Live'
    })
    // Deleted/missing bot falls back to persisted snapshot name.
    const resolveMissing = botItemOwnerOfMail(() => [])
    expect(resolveMissing(makeItemMailRow(`${BOT_ITEM_MAIL_ID_PREFIX}1`, payload))).toEqual({
      botId: 'bot-1',
      name: 'Review Bot Snapshot'
    })
    // Non-Orca sender or non-item-mail ID is rejected even if payload carries itemOwner.
    expect(
      resolve(makeItemMailRow(`${BOT_ITEM_MAIL_ID_PREFIX}1`, payload, 'agent:spoof'))
    ).toBeNull()
    expect(resolve(makeItemMailRow('msg_ordinary_1', payload, BOT_ITEM_MAIL_SENDER))).toBeNull()
    // Legacy mail without itemOwner retains today's null fallback with zero lookups.
    const legacyPayload = JSON.stringify({
      botItems: [{ uid: 'item-1', number: 1, eventId: 'e1', kind: 'commented' }]
    })
    expect(resolve(makeItemMailRow(`${BOT_ITEM_MAIL_ID_PREFIX}2`, legacyPayload))).toBeNull()
    expect(parseBotItemMailOwner(legacyPayload)).toBeNull()
    expect(readBotItemOwner({ botId: '   ', name: 'X' })).toBeNull()
  })

  it('performs zero ownership lookups and keeps flat admission bound across restart/eviction at N and 10N', () => {
    const N = 100
    const TEN_N = 1000
    const bots = Array.from({ length: 20 }, (_, i) => ({
      id: `bot-${i}`,
      name: `Bot ${i}`
    }))
    const buildRows = (count: number) =>
      Array.from({ length: count }, (_, i) =>
        makeItemMailRow(
          `${BOT_ITEM_MAIL_ID_PREFIX}${i}`,
          JSON.stringify({
            botItems: [{ uid: `uid-${i}`, number: i + 1, eventId: `e${i}`, kind: 'commented' }],
            itemOwner: { botId: `bot-${i % 20}`, name: `Snapshot ${i % 20}` }
          })
        )
      )

    const rowsN = buildRows(N)
    const rows10N = buildRows(TEN_N)

    // Fresh resolver per run simulates cold process restart with zero warm cache.
    const runCold = (rows: readonly MessageRow[]) => {
      let catalogReads = 0
      const trackedBots = bots.slice()
      const mapSpy = vi.spyOn(trackedBots, 'map')
      const resolver = botItemOwnerOfMail(() => {
        catalogReads++
        return trackedBots
      })
      let resolved = 0
      for (const row of rows) {
        const owner = resolver(row)
        if (owner && owner.name.startsWith('Bot ')) {
          resolved++
        }
      }
      return { resolved, catalogReads, catalogIndexBuilds: mapSpy.mock.calls.length }
    }

    const runN = runCold(rowsN)
    const run10N = runCold(rows10N)

    expect(runN.resolved).toBe(N)
    expect(run10N.resolved).toBe(TEN_N)
    // Pure in-memory synchronous admission: zero ownership DB lookups and flat 1 catalog index
    // build across both N=100 and 10N=1,000 cold admissions after restart/eviction.
    expect(runN.catalogIndexBuilds).toBe(1)
    expect(run10N.catalogIndexBuilds).toBe(1)
    expect(runN.catalogReads).toBe(N)
    expect(run10N.catalogReads).toBe(TEN_N)
  })
})

describe('journal item_owner_json downgrade safety, edit/settle, and bounded frames', () => {
  it('persists owner in additive column without bumping user_version or adding keys to payload_json', () => {
    const db = new Database(':memory:')
    migrateJournalDomainSchema(db)
    expect(db.pragma('user_version', { simple: true })).toBe(JOURNAL_DOMAIN_SCHEMA_VERSION)

    const sessionId = 'session-downgrade'
    const epoch = 'epoch-1'
    const target = { sessionId, epoch }
    db.prepare(
      `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence,context_boundary,queue_revision)
       VALUES(?,'ws-1',?,0,1,0,0)`
    ).run(sessionId, epoch)

    const owner = normalizeBotItemOwner('bot-review', 'Review Bot')!
    const itemMailBody: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Use "Try again".' }],
      from: {
        kind: 'agent',
        senders: [],
        orchestration: {
          message: 'mail-notice',
          mailbox: 'orca_session_id:session-downgrade',
          dispatchId: null,
          messages: [
            {
              messageId: `${BOT_ITEM_MAIL_ID_PREFIX}42`,
              runId: 'run_unbound',
              from: BOT_ITEM_MAIL_SENDER
            }
          ],
          itemOwner: owner
        }
      }
    }

    const card: QueuedMessageRow = {
      messageId: 'q-item-1',
      position: 1,
      body: itemMailBody,
      fingerprint: agentSessionSendBodyFingerprint(sessionId, itemMailBody),
      state: 'waiting',
      holdReason: null,
      returnedReason: null,
      returnedRejection: null,
      consumedAs: null,
      queuedAt: { epoch, sequence: 1 }
    }
    insertJournalDomainQueueRow(db, target, card)

    // Human edit preserves itemOwner and drops `from`.
    const prior = journalDomainQueueRow(db, target, 'q-item-1')!
    expect(botItemMailOwner(prior.card.body.from)).toEqual(owner)

    const edit = queuedMessageUpdateDecision(prior.card, sessionId, {
      messageId: 'q-item-1',
      expectedBodyFingerprint: prior.card.fingerprint,
      text: 'Use "Try again" everywhere.'
    })
    expect(edit.status).toBe('ready')
    if (edit.status !== 'ready') {
      throw new Error('expected ready edit')
    }
    expect(edit.body.from).toBeUndefined()
    expect(edit.body.itemOwner).toEqual(owner)
    // Fingerprint matches an identical unattributed user message body.
    const plainBody: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Use "Try again" everywhere.' }]
    }
    expect(edit.fingerprint).toBe(agentSessionSendBodyFingerprint(sessionId, plainBody))

    replaceJournalDomainQueueRow(db, target, prior, {
      ...prior.card,
      body: edit.body,
      fingerprint: edit.fingerprint
    })

    // Settled edited message and settled bot-item-note written to journal_items.
    const settledEditedItem: AgentJournalRenderItem = {
      itemId: 'item-edited-1',
      revision: 1,
      sequence: 2,
      observedAt: 1000,
      body: edit.body
    }
    const settledNoteItem: AgentJournalRenderItem = {
      itemId: 'item-note-1',
      revision: 1,
      sequence: 3,
      observedAt: 2000,
      body: {
        kind: 'bot-item-note',
        noteId: 'm42',
        by: 'owner',
        entries: [
          {
            uid: 'item-uid-1',
            number: 1,
            title: 'Check retry wording',
            status: 'working',
            event: 'commented',
            text: 'Use "Try again".'
          }
        ],
        owner
      }
    }
    db.exec('BEGIN')
    writeJournalDomainCurrentItem(db, target, {
      item: settledEditedItem,
      ownerFence: 1,
      hidden: false
    })
    writeJournalDomainCurrentItem(db, target, {
      item: settledNoteItem,
      ownerFence: 1,
      hidden: false
    })
    db.exec('COMMIT')

    // Old reader check: raw payload_json / wire_json carry ZERO new owner keys -> zero journal_read_only.
    const oldStrictMessageBody = strictStorage(
      z.object({
        kind: z.literal('message'),
        role: z.literal('user'),
        blocks: z.array(z.object({ type: z.literal('text'), text: z.string() }))
      })
    )
    const oldStrictNoteBody = strictStorage(
      z.object({
        kind: z.literal('bot-item-note'),
        noteId: z.string(),
        by: z.literal('owner'),
        entries: z.array(
          z.object({
            uid: z.string(),
            number: z.number(),
            title: z.string(),
            status: z.string(),
            event: z.string(),
            text: z.string().optional()
          })
        )
      })
    )

    const rawQueue = db
      .prepare('SELECT payload_json, item_owner_json FROM journal_queue_cards WHERE message_id=?')
      .get('q-item-1')!
    expect(String(rawQueue.payload_json)).not.toContain('itemOwner')
    expect(
      storageVerdict(oldStrictMessageBody, JSON.parse(String(rawQueue.payload_json)).body)
    ).toBe('stored')

    const rawEdited = db
      .prepare('SELECT payload_json, wire_json, item_owner_json FROM journal_items WHERE item_id=?')
      .get('item-edited-1')!
    expect(String(rawEdited.payload_json)).not.toContain('itemOwner')
    expect(
      storageVerdict(oldStrictMessageBody, JSON.parse(String(rawEdited.payload_json)).body)
    ).toBe('stored')

    const rawNote = db
      .prepare('SELECT payload_json, wire_json, item_owner_json FROM journal_items WHERE item_id=?')
      .get('item-note-1')!
    expect(String(rawNote.payload_json)).not.toContain('"owner":')
    expect(storageVerdict(oldStrictNoteBody, JSON.parse(String(rawNote.payload_json)).body)).toBe(
      'stored'
    )

    // New reader hydrates itemOwner and owner intact from item_owner_json.
    const rereadQueue = journalDomainQueueRow(db, target, 'q-item-1')!
    expect(rereadQueue.card.body.itemOwner).toEqual(owner)

    const forms = readJournalDomainClientForms(db, target, ['item-edited-1', 'item-note-1'])
    const rereadEdited = forms.get('item-edited-1')!.item
    const rereadNote = forms.get('item-note-1')!.item
    expect(rereadEdited.body.kind === 'message' && rereadEdited.body.itemOwner).toEqual(owner)
    expect(rereadNote.body.kind === 'bot-item-note' && rereadNote.body.owner).toEqual(owner)

    // Settled edited message projects itemOwner onto NativeChatMessage so UI keeps `For <Bot>`.
    expect(nativeChatMessageSenderFields(rereadEdited.body, 'user').itemOwner).toEqual(owner)

    // Dispatch placement rewrite and item-detail reads preserve item_owner_json without wiping it.
    const dispatchItem = readJournalDomainDispatchItem(db, target, 'item-edited-1')!
    expect(dispatchItem.item.body.kind === 'message' && dispatchItem.item.body.itemOwner).toEqual(
      owner
    )
    db.exec('BEGIN')
    placeJournalDomainDispatchItem(
      db,
      target,
      dispatchItem,
      { sequence: 4, observedAt: 3000 },
      false
    )
    db.exec('COMMIT')
    const afterPlace = readJournalDomainItemDetail(db, target, 'item-edited-1')!
    expect(afterPlace.body.kind === 'message' && afterPlace.body.itemOwner).toEqual(owner)
    const noteDetail = readJournalDomainItemDetail(db, target, 'item-note-1')!
    expect(noteDetail.body.kind === 'bot-item-note' && noteDetail.body.owner).toEqual(owner)

    db.close()
  })

  it('preserves known itemOwner and note owner across boundedFrameItem and boundedQueuePublication', () => {
    const owner = normalizeBotItemOwner('bot-review', 'Review Bot')!
    const hugeText = 'x'.repeat(120_000)
    const oversizedMessage: AgentJournalRenderItem = {
      itemId: 'item-big-1',
      revision: 1,
      sequence: 1,
      observedAt: 1000,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: hugeText }],
        itemOwner: owner
      }
    }
    const bounded = boundedFrameItem(measureHistoryItem(oversizedMessage))
    expect(bounded.item.body.kind).toBe('message')
    if (bounded.item.body.kind === 'message') {
      expect(bounded.item.body.itemOwner).toEqual(owner)
    }

    // Queue publication keeps itemOwner on every kept card when bounding a large queue.
    const cards = Array.from({ length: 20 }, (_, i) => ({
      messageId: `q-${i}`,
      position: i + 1,
      state: 'waiting' as const,
      itemOwner: owner,
      body: {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: 'a'.repeat(40_000) }]
      }
    }))
    const boundedQueue = boundedQueuePublication({
      queuedMessages: cards,
      queuePause: null,
      nextQueuedMessageId: null
    })
    expect(boundedQueue.queuedMessages.length).toBeGreaterThan(0)
    expect(boundedQueue.queuedMessages.length).toBeLessThan(cards.length)
    expect(
      Buffer.byteLength(JSON.stringify(boundedQueue.queuedMessages), 'utf8')
    ).toBeLessThanOrEqual(BOUNDED_FRAME_CONTENT_BUDGET_BYTES)
    for (const kept of boundedQueue.queuedMessages) {
      expect(kept.itemOwner).toEqual(owner)
    }
  })
})
