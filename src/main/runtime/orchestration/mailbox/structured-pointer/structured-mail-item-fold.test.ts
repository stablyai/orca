import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { orchestrationMailNotice } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/bot-item-mail-sender'
import {
  botItemMailOwner,
  isBotItemMailSource,
  parseBotItemMailOwner
} from '../../../../../shared/bots/bot-item-owner'
import { setAgentSessionAttachmentStore } from '../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { StructuredMailboxPointerHost } from './structured-mailbox-pointer-host-contract'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'

const SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000010')
const MAILBOX = `orca_session_id:${SESSION}`

async function drain(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
  for (let turn = 0; turn < 10; turn++) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(0)
  }
}

describe('structured mail: non-image ORCA:ITEMS folding', () => {
  let db: OrchestrationDb
  let cards: AgentJournalMessageItem[]

  const makeDelivery = () => {
    const host: StructuredMailboxPointerHost = {
      currentFence: () => 1,
      send: async (input) => {
        input.admitted?.()
        cards.push(input.body)
        return { kind: 'sent', state: 'accepted' }
      },
      observe: async () => ({ kind: 'accepted' }),
      observeMail: async () => ({
        epoch: '1',
        state: { kind: 'accepted' },
        body: null,
        withdrawal: 'unknown'
      }),
      idle: async () => false,
      wakeQueue: () => undefined,
      withdraw: async () => ({ kind: 'accepted' }),
      watchJournal: () => () => undefined
    }
    return new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => db,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: (handle) =>
        handle === MAILBOX ? { sessionId: SESSION, dispatchId: null } : null,
      mailboxEnded: () => false,
      unresolvedCustody: () => 'elsewhere',
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'peer', agent: null }),
      itemOwner: (message) => parseBotItemMailOwner(message.payload),
      host
    })
  }

  const itemMail = (payload?: Record<string, unknown>, subject = 'item changed') =>
    db.insertMessage({
      from: BOT_ITEM_MAIL_SENDER,
      to: MAILBOX,
      subject,
      ...(payload ? { payload: JSON.stringify(payload) } : {}),
      orcaAuthored: 'item-mail'
    }).id

  const cardIds = () =>
    cards.map((body) => orchestrationMailNotice(body.from)?.messages.map((m) => m.messageId) ?? [])

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    db = new OrchestrationDb(':memory:')
    cards = []
  })

  afterEach(() => {
    setAgentSessionAttachmentStore(null)
    db.close()
    vi.useRealTimers()
  })

  it('folds non-image ORCA:ITEMS mail queued while busy into one card with itemOwner intact', async () => {
    const delivery = makeDelivery()
    const owner = { botId: 'bot-1', name: 'Ops Bot' }
    const ids = [
      itemMail({ itemOwner: owner }, 'item 1 updated'),
      itemMail({ itemOwner: owner }, 'item 2 updated'),
      itemMail({ itemOwner: owner }, 'item 3 updated')
    ]
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(cardIds()).toEqual([ids])
    const card = cards[0]!
    expect(isBotItemMailSource(card.from)).toBe(true)
    expect(botItemMailOwner(card.from)).toEqual(owner)
    expect(card.blocks[0]).toMatchObject({
      text: expect.stringContaining('bot item comment <n>')
    })
  })

  it('keeps image-bearing ORCA:ITEMS mail solo with attachments while folding non-image item mail', async () => {
    const rootDir = '/tmp/orca-test-item-mail-attachments'
    const imagePath = join(rootDir, '11111111-1111-4111-8111-111111111111', 'shot.png')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botItemMailImageBlocks only reads rootDir.
    setAgentSessionAttachmentStore({ rootDir } as never)
    const delivery = makeDelivery()
    const first = itemMail(undefined, 'first update')
    const second = itemMail(undefined, 'second update')
    const withImage = itemMail({ images: [imagePath] }, 'screenshot comment')
    const after = itemMail(undefined, 'after update')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(cardIds()).toEqual([[first, second], [withImage], [after]])
    expect(cards[1]!.blocks).toContainEqual({ type: 'image-ref', path: imagePath })
  })

  it('does not fold ORCA:ITEMS mail across different or missing itemOwner values', async () => {
    const delivery = makeDelivery()
    const botA = { botId: 'bot-a', name: 'Bot A' }
    const botB = { botId: 'bot-b', name: 'Bot B' }
    const a1 = itemMail({ itemOwner: botA }, 'a1')
    const a2 = itemMail({ itemOwner: botA }, 'a2')
    const b1 = itemMail({ itemOwner: botB }, 'b1')
    const legacy = itemMail(undefined, 'legacy')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(cardIds()).toEqual([[a1, a2], [b1], [legacy]])
    expect(botItemMailOwner(cards[0]!.from)).toEqual(botA)
    expect(botItemMailOwner(cards[1]!.from)).toEqual(botB)
    expect(botItemMailOwner(cards[2]!.from)).toBeNull()
  })

  it('does not fold owner-sourced ORCA:ITEMS mail with non-owner item mail for the same bot', async () => {
    const delivery = makeDelivery()
    const owner = { botId: 'bot-1', name: 'Ops Bot' }
    const owned = itemMail({ itemOwner: owner, ownerSourced: true }, 'owner comment')
    const nonOwner = itemMail({ itemOwner: owner }, 'teammate comment')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(cardIds()).toEqual([[owned], [nonOwner]])
  })

  it('sends owner-sourced ORCA:ITEMS mail past a waiting peer-mail card while keeping non-owner mail held', async () => {
    const waiting = new Set<string>()
    const delivery = new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => db,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: (handle) =>
        handle === MAILBOX ? { sessionId: SESSION, dispatchId: null } : null,
      mailboxEnded: () => false,
      unresolvedCustody: () => 'elsewhere',
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'peer', agent: null }),
      itemOwner: (message) => parseBotItemMailOwner(message.payload),
      host: {
        currentFence: () => 1,
        send: async (input) => {
          waiting.add(input.operationId)
          input.admitted?.()
          cards.push(input.body)
          return { kind: 'queued' }
        },
        observe: async (_sessionId, operationId) => ({
          kind: waiting.has(operationId) ? 'waiting' : 'accepted'
        }),
        observeMail: async (attempt) => ({
          epoch: '1',
          state: { kind: waiting.has(attempt.operation_id) ? 'waiting' : 'accepted' },
          body: null,
          withdrawal: 'unknown'
        }),
        waitingCard: async (_sessionId, operationId) => waiting.has(operationId),
        idle: async () => false,
        wakeQueue: () => undefined,
        withdraw: async () => ({ kind: 'accepted' }),
        watchJournal: () => () => undefined
      }
    })
    const owner = { botId: 'bot-1', name: 'Ops Bot' }
    const peer = db.insertMessage({
      from: 'orca_session_id:peer',
      to: MAILBOX,
      subject: 'peer status'
    }).id
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(cardIds()).toEqual([[peer]])

    const nonOwnerIds: string[] = []
    for (let i = 0; i < 50; i += 1) {
      nonOwnerIds.push(
        i === 0
          ? itemMail({ itemOwner: owner, ownerSourced: 'true' }, `string-flag-${i}`)
          : i === 1
            ? db.insertMessage({
                from: BOT_ITEM_MAIL_SENDER,
                to: MAILBOX,
                subject: `invalid-json-${i}`,
                payload: '{not json',
                orcaAuthored: 'item-mail'
              }).id
            : itemMail({ itemOwner: owner }, `teammate comment ${i}`)
      )
    }
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(cardIds()).toEqual([[peer]])

    const owned = itemMail({ itemOwner: owner, ownerSourced: true }, 'owner comment')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(cardIds()).toEqual([[peer], [owned]])
    expect(nonOwnerIds.every((id) => db.getMessageById(id)?.delivered_at === null)).toBe(true)
  })
})
