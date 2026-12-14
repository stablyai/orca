import { describe, expect, it } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { weComReplyAccount } from '../../shared/connector-bot-wecom-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { WeComReplyBody } from './wecom-ws-types'
import { MAX_DELIVERY_ATTEMPTS, WeComReplyDrainer } from './wecom-reply-drainer'
import { WeComStateStore } from './wecom-state-store'

const BOT = 'wecom-bot-0001'
const OTHER_BOT = 'wecom-bot-0002'
const OWNER = 'zhangsan'
const GROUP = 'wr_group_0001'

function row(
  overrides: Partial<JournalConnectorReplyRow> & {
    outcome?: 'answered' | 'quiet' | 'no_answer'
    prose?: string
  } = {}
): JournalConnectorReplyRow {
  const deliveryId = overrides.deliveryId ?? 'msg-1'
  const externalId = overrides.conversation?.externalId ?? `${BOT}:single:${OWNER}`
  return {
    account: weComReplyAccount(BOT),
    deliveryId,
    conversation: { source: 'wecom', externalId },
    sessionId: 's1',
    epoch: 'e1',
    messageId: `m-${deliveryId}`,
    queued: false,
    fill: {
      outcome: overrides.outcome ?? 'answered',
      answerDeliveryId: deliveryId,
      prose: overrides.prose ?? 'Build is green.',
      filledAt: 1
    },
    ...overrides
  }
}

function createDrainer(owed: JournalConnectorReplyRow[], now = 10_000) {
  const sent = new Set<string>()
  const journal: ConnectorReplyJournal = {
    read: async () => [],
    readOwed: async (account, after, limit) =>
      owed
        .filter((entry) => entry.account === account && !sent.has(`${account}:${entry.deliveryId}`))
        .filter((entry) => after === null || entry.deliveryId > after)
        .slice(0, limit),
    fillOutcomes: async () => true,
    sent: async (keys) => {
      keys.forEach((key) => sent.add(`${key.account}:${key.deliveryId}`))
    }
  }
  const store = new WeComStateStore(':memory:')
  const frames: { wecomBotId: string; reqId: string; body: WeComReplyBody }[] = []
  let refuse = false
  const drainer = new WeComReplyDrainer({
    stateStore: store,
    replyJournal: () => journal,
    send: async (wecomBotId, reqId, body) => {
      if (refuse) {
        throw new Error('wecom_reply_failed:40001')
      }
      frames.push({ wecomBotId, reqId, body })
    },
    listBotIds: () => [BOT, OTHER_BOT],
    now: () => now,
    retryBaseMs: 1_000
  })
  return {
    drainer,
    store,
    frames,
    sent,
    refuse: (value: boolean) => {
      refuse = value
    }
  }
}

describe('WeComReplyDrainer', () => {
  it('answers on the callback request id and only then stops owing the row', async () => {
    const { drainer, store, frames, sent } = createDrainer([row()])
    store.rememberReplyBinding({
      wecomBotId: BOT,
      externalId: `${BOT}:single:${OWNER}`,
      deliveryId: 'msg-1',
      reqId: 'callback_msg-1',
      streamId: 'orca-msg-1',
      streamStartedAt: 9_000,
      placeholderAccepted: true,
      createdAt: 9_000
    })

    await drainer.drain(BOT)

    expect(frames).toEqual([
      {
        wecomBotId: BOT,
        reqId: 'callback_msg-1',
        body: {
          msgtype: 'stream',
          stream: { id: 'orca-msg-1', finish: true, content: 'Build is green.' }
        }
      }
    ])
    expect(sent.size).toBe(1)
    expect(store.getReplyBinding(`${BOT}:single:${OWNER}`, 'msg-1')).toBeNull()
    drainer.stop()
    store.close()
  })

  it('keeps the row owed when the platform refuses, so it is never reported as delivered', async () => {
    const { drainer, store, frames, sent, refuse } = createDrainer([row()])
    store.rememberReplyBinding({
      wecomBotId: BOT,
      externalId: `${BOT}:single:${OWNER}`,
      deliveryId: 'msg-1',
      reqId: 'callback_msg-1',
      createdAt: 9_000
    })
    refuse(true)

    await drainer.drain(BOT)

    expect(frames).toEqual([])
    expect(sent.size).toBe(0)
    expect(store.getReplyBinding(`${BOT}:single:${OWNER}`, 'msg-1')).not.toBeNull()
    drainer.stop()
    store.close()
  })

  it('sends a message instead of finishing a stream past its deadline', async () => {
    const { drainer, store, frames, sent } = createDrainer([row()], 10 * 60 * 1_000)
    store.rememberReplyBinding({
      wecomBotId: BOT,
      externalId: `${BOT}:single:${OWNER}`,
      deliveryId: 'msg-1',
      reqId: 'callback_msg-1',
      streamId: 'orca-msg-1',
      streamStartedAt: 0,
      placeholderAccepted: true,
      createdAt: 0
    })

    await drainer.drain(BOT)

    expect(frames[0]!.body).toEqual({
      msgtype: 'markdown',
      markdown: { content: 'Build is green.' }
    })
    expect(sent.size).toBe(1)
    drainer.stop()
    store.close()
  })

  it('abandons a reply whose 24-hour window has closed instead of retrying it for ever', async () => {
    const dayMs = 24 * 60 * 60 * 1_000
    const { drainer, store, frames, sent } = createDrainer([row()], 2 * dayMs)
    store.rememberReplyBinding({
      wecomBotId: BOT,
      externalId: `${BOT}:single:${OWNER}`,
      deliveryId: 'msg-1',
      reqId: 'callback_msg-1',
      createdAt: 1_000
    })

    await drainer.drain(BOT)
    await drainer.drain(BOT)

    expect(frames).toEqual([])
    expect(sent.size).toBe(0)
    drainer.stop()
    store.close()
  })

  it('stops sending a reply the platform keeps refusing, without claiming it was delivered', async () => {
    const { drainer, store, frames, sent, refuse } = createDrainer([row()])
    store.rememberReplyBinding({
      wecomBotId: BOT,
      externalId: `${BOT}:single:${OWNER}`,
      deliveryId: 'msg-1',
      reqId: 'callback_msg-1',
      createdAt: 9_000
    })
    refuse(true)

    for (let attempt = 0; attempt < MAX_DELIVERY_ATTEMPTS + 2; attempt += 1) {
      await drainer.drain(BOT)
    }

    expect(sent.size).toBe(0)
    expect(store.getReplyBinding(`${BOT}:single:${OWNER}`, 'msg-1')).not.toBeNull()
    const attempted = frames.length
    await drainer.drain(BOT)
    expect(frames.length).toBe(attempted)
    drainer.stop()
    store.close()
  })

  it('answers a group row into its own conversation request id, never the direct chat', async () => {
    const groupRow = row({
      deliveryId: 'msg-g1',
      conversation: { source: 'wecom', externalId: `${BOT}:group:${GROUP}` }
    })
    const { drainer, store, frames } = createDrainer([groupRow])
    store.rememberReplyBinding({
      wecomBotId: BOT,
      externalId: `${BOT}:group:${GROUP}`,
      deliveryId: 'msg-g1',
      reqId: 'callback_msg-g1',
      createdAt: 9_000
    })

    await drainer.drain(BOT)

    expect(frames).toHaveLength(1)
    expect(frames[0]!.reqId).toBe('callback_msg-g1')
    drainer.stop()
    store.close()
  })

  it('leaves a row owed when its callback binding is gone, rather than claiming it was sent', async () => {
    const { drainer, store, frames, sent } = createDrainer([row()])

    await drainer.drain(BOT)

    expect(frames).toEqual([])
    expect(sent.size).toBe(0)
    drainer.stop()
    store.close()
  })

  it('marks a quiet reply sent without posting anything to the chat', async () => {
    const { drainer, store, frames, sent } = createDrainer([row({ outcome: 'quiet' })])
    store.rememberReplyBinding({
      wecomBotId: BOT,
      externalId: `${BOT}:single:${OWNER}`,
      deliveryId: 'msg-1',
      reqId: 'callback_msg-1',
      createdAt: 9_000
    })

    await drainer.drain(BOT)

    expect(frames).toEqual([])
    expect(sent.size).toBe(1)
    drainer.stop()
    store.close()
  })

  it('never sends another bot account rows', async () => {
    const foreign = row({
      account: weComReplyAccount(OTHER_BOT),
      conversation: { source: 'wecom', externalId: `${OTHER_BOT}:single:${OWNER}` }
    })
    const { drainer, store, frames, sent } = createDrainer([foreign])
    store.rememberReplyBinding({
      wecomBotId: OTHER_BOT,
      externalId: `${OTHER_BOT}:single:${OWNER}`,
      deliveryId: 'msg-1',
      reqId: 'callback_other',
      createdAt: 9_000
    })

    await drainer.drain(BOT)

    expect(frames).toEqual([])
    expect(sent.size).toBe(0)
    drainer.stop()
    store.close()
  })
})
