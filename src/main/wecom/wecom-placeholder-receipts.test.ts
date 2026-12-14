// Placeholder receipts must not accumulate: a message whose answer never reads its receipt releases it,
// while an answer still on its way — in this conversation or another — keeps its own.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { Bot } from '../../shared/bot-types'
import { weComReplyAccount } from '../../shared/connector-bot-wecom-contract'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { WeComBridge } from './wecom-bridge'
import type { WeComRoutedMessage } from './wecom-router'
import { WeComStateStore } from './wecom-state-store'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const BOT_ID = 'wecom-bot-0001'
const OWNER = 'zhangsan'
const OTHER = 'lisi'
const DAY_MS = 24 * 60 * 60 * 1_000

function fakeSecretStore(): void {
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (plaintext) => Buffer.from(`ENC:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext) => ciphertext.subarray(4).toString('utf-8')
  })
}

function row(params: {
  deliveryId: string
  externalId: string
  outcome?: 'answered' | 'quiet'
  /** The earliest delivery of the same turn: two messages answered together share it. */
  answerDeliveryId?: string
}): JournalConnectorReplyRow {
  return {
    account: weComReplyAccount(BOT_ID),
    deliveryId: params.deliveryId,
    conversation: { source: 'wecom', externalId: params.externalId },
    sessionId: 's1',
    epoch: 'e1',
    messageId: `m-${params.deliveryId}`,
    queued: false,
    fill: {
      outcome: params.outcome ?? 'answered',
      answerDeliveryId: params.answerDeliveryId ?? params.deliveryId,
      ...(params.outcome === 'quiet' ? {} : { prose: 'All green.' }),
      filledAt: 1
    }
  }
}

function routed(msgid: string, sender = OWNER): WeComRoutedMessage {
  return {
    credential: {
      wecomBotId: BOT_ID,
      secret: 'secret-0001-aaaaaaaa',
      botId: 'bot-a',
      ownerWecomUserId: OWNER,
      updatedAt: '2026-01-01T00:00:00.000Z'
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge reads only id, name, agent and paused.
    bot: { id: 'bot-a', name: 'Scout', agent: 'claude', paused: false } as unknown as Bot,
    reqId: `callback_${msgid}`,
    body: { msgid },
    msgid,
    externalId: `${BOT_ID}:single:${sender}`,
    conversationId: sender,
    senderUserId: sender,
    text: 'is the build green?',
    role: 'owner',
    isGroup: false
  }
}

describe('WeCom placeholder receipts', () => {
  const stores: WeComStateStore[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    fakeSecretStore()
  })

  afterEach(() => {
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    for (const store of stores.splice(0)) {
      store.close()
    }
  })

  function harness(options: { now?: () => number; refuseSend?: () => boolean } = {}) {
    const store = new WeComStateStore(':memory:')
    stores.push(store)
    let owed: JournalConnectorReplyRow[] = []
    const sent: string[] = []
    const journal: ConnectorReplyJournal = {
      read: async () => [],
      readOwed: async (account, after, limit) =>
        owed
          .filter((entry) => entry.account === account && !sent.includes(entry.deliveryId))
          .filter((entry) => after === null || entry.deliveryId > after)
          .slice(0, limit),
      fillOutcomes: async () => true,
      sent: async (keys) => keys.forEach((key) => sent.push(key.deliveryId))
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge uses only start, send and linkedChat.
    const seam = {
      linkedChat: () => null,
      start: async () => ({ initial: { outcome: 'accepted' } }),
      send: async () => ({ outcome: 'accepted' })
    } as unknown as ExternalConversationSeam
    const bridge = new WeComBridge({
      seam: () => seam,
      host: () => ({}),
      stateStore: store,
      send: async () => {
        if (options.refuseSend?.()) {
          throw new Error('wecom_reply_failed:40001')
        }
      },
      listBotIds: () => [BOT_ID],
      replyJournal: () => journal,
      ...(options.now ? { now: options.now } : {})
    })
    return {
      bridge,
      store,
      sent,
      setOwed: (rows: JournalConnectorReplyRow[]) => {
        owed = rows
      },
      /** A message the bot answered as usual: its placeholder receipt is held until then. */
      admit: (msgid: string, sender = OWNER) => bridge.dispatchInbound(routed(msgid, sender))
    }
  }

  it('releases the receipt of a quiet turn, which sends nothing', async () => {
    const { bridge, store, sent, setOwed, admit } = harness()
    await admit('msg-1')
    expect(bridge.pendingReceiptCount()).toBe(1)

    setOwed([
      row({ deliveryId: 'msg-1', externalId: `${BOT_ID}:single:${OWNER}`, outcome: 'quiet' })
    ])
    await bridge.drainReplies(BOT_ID)

    expect(sent).toEqual(['msg-1'])
    expect(bridge.pendingReceiptCount()).toBe(0)
    expect(store.getReplyBinding(`${BOT_ID}:single:${OWNER}`, 'msg-1')).toBeNull()
  })

  it('releases a receipt whose binding is gone, as after a takeover', async () => {
    const { bridge, store, sent, setOwed, admit } = harness()
    await admit('msg-2')
    store.clearReplyBindings(BOT_ID)
    setOwed([row({ deliveryId: 'msg-2', externalId: `${BOT_ID}:single:${OWNER}` })])

    await bridge.drainReplies(BOT_ID)

    expect(sent).toEqual([])
    expect(bridge.pendingReceiptCount()).toBe(0)
  })

  it('releases a receipt whose reply window has closed', async () => {
    let clock = 10_000
    const { bridge, sent, setOwed, admit } = harness({ now: () => clock })
    await admit('msg-3')
    clock += 2 * DAY_MS
    setOwed([row({ deliveryId: 'msg-3', externalId: `${BOT_ID}:single:${OWNER}` })])

    await bridge.drainReplies(BOT_ID)

    expect(sent).toEqual([])
    expect(bridge.pendingReceiptCount()).toBe(0)
  })

  it('releases every receipt a bot held when it is cleared, and none of another bot’s', async () => {
    const { bridge, admit } = harness()
    await admit('msg-4')
    await admit('msg-5', OTHER)
    expect(bridge.pendingReceiptCount()).toBe(2)

    // Another bot's receipts are not this bot's to release.
    bridge.clearBot('wecom-bot-9999')

    expect(bridge.pendingReceiptCount()).toBe(2)
    bridge.clearBot(BOT_ID)
    expect(bridge.pendingReceiptCount()).toBe(0)
  })

  it('releases receipts when the bridge stops, so a shutdown holds nothing', async () => {
    const { bridge, admit } = harness()
    await admit('msg-6')

    bridge.stop()

    expect(bridge.pendingReceiptCount()).toBe(0)
  })

  it('keeps a receipt whose answer is still on its way, even while another is released', async () => {
    const { bridge, sent, setOwed, admit } = harness()
    await admit('msg-7')
    await admit('msg-8', OTHER)
    expect(bridge.pendingReceiptCount()).toBe(2)

    // Only the first conversation's turn has ended (quietly); the other still owes an answer.
    setOwed([
      row({ deliveryId: 'msg-7', externalId: `${BOT_ID}:single:${OWNER}`, outcome: 'quiet' })
    ])
    await bridge.drainReplies(BOT_ID)

    expect(sent).toEqual(['msg-7'])
    expect(bridge.pendingReceiptCount()).toBe(1)
  })

  it('releases every receipt of a group folded into one answer, and only that group', async () => {
    const { bridge, sent, setOwed, admit } = harness()
    await admit('msg-1')
    await admit('msg-2')
    // Another conversation still owes an answer: its receipt is its own.
    await admit('msg-3', OTHER)
    expect(bridge.pendingReceiptCount()).toBe(3)

    // One turn answered the first two: the journal groups them under the earliest delivery.
    setOwed([
      row({ deliveryId: 'msg-1', externalId: `${BOT_ID}:single:${OWNER}` }),
      row({
        deliveryId: 'msg-2',
        externalId: `${BOT_ID}:single:${OWNER}`,
        answerDeliveryId: 'msg-1'
      })
    ])
    await bridge.drainReplies(BOT_ID)

    expect(sent.sort()).toEqual(['msg-1', 'msg-2'])
    expect(bridge.pendingReceiptCount()).toBe(1)
  })

  it('keeps the receipt through a refused answer so its retry answers from it', async () => {
    let refuse = true
    const { bridge, store, sent, setOwed, admit } = harness({ refuseSend: () => refuse })
    await admit('msg-9')
    setOwed([row({ deliveryId: 'msg-9', externalId: `${BOT_ID}:single:${OWNER}` })])

    await bridge.drainReplies(BOT_ID)
    expect(sent).toEqual([])

    refuse = false
    await bridge.drainReplies(BOT_ID)

    expect(sent).toEqual(['msg-9'])
    // The first attempt read the receipt and remembered it in the binding; nothing is duplicated.
    expect(bridge.pendingReceiptCount()).toBe(0)
    expect(store.getReplyBinding(`${BOT_ID}:single:${OWNER}`, 'msg-9')).toBeNull()
  })
})
