import { describe, expect, it, vi } from 'vitest'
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
  let deferred = false
  let refuse = false
  let attempts = 0
  const drainer = new WeComReplyDrainer({
    stateStore: store,
    authorizeReply: () => (deferred ? 'defer' : true),
    replyJournal: () => journal,
    send: async (wecomBotId, reqId, body) => {
      // A refused frame is still an attempt: count it before the platform rejects it.
      attempts += 1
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
    journal,
    drainer,
    store,
    frames,
    sent,
    defer: (value: boolean) => {
      deferred = value
    },
    attempts: () => attempts,
    refuse: (value: boolean) => {
      refuse = value
    }
  }
}

describe('WeComReplyDrainer', () => {
  it('defers both halves of an answer filled across the page cursor during a drain', async () => {
    const rows = Array.from({ length: 50 }, (_, i) =>
      row({ deliveryId: String(i + 2).padStart(3, '0') })
    )
    const { journal, drainer, store, frames, sent } = createDrainer(rows)
    const first = row({ deliveryId: '001' })
    for (const deliveryId of ['001', '101']) {
      store.rememberReplyBinding({
        wecomBotId: BOT,
        externalId: first.conversation.externalId,
        deliveryId,
        reqId: deliveryId,
        createdAt: 9000
      })
    }
    journal.readAnswerIndex = async () => {
      const snapshot = rows.map((r) => ({
        deliveryId: r.deliveryId,
        answerDeliveryId: r.fill!.answerDeliveryId,
        source: r.conversation.source,
        externalId: r.conversation.externalId
      }))
      if (rows.length === 50) {
        rows.unshift(first)
        rows.push(row({ deliveryId: '101', fill: first.fill }))
      }
      return snapshot
    }
    await drainer.drain(BOT)
    expect(frames).toHaveLength(0)
    await drainer.drain(BOT)
    expect(frames.map((f) => f.reqId)).toEqual(['001'])
    expect(sent.size).toBe(2)
    drainer.stop()
  })

  it('sends one answer for nonadjacent requests across journal pages and settles both', async () => {
    const rows = Array.from({ length: 102 }, (_, i) =>
      row({ deliveryId: String(i).padStart(3, '0') })
    )
    const shared = rows[49]!
    rows[101]!.fill = shared.fill
    const { drainer, store, frames, sent } = createDrainer(rows)
    for (const id of ['049', '101', '100']) {
      store.rememberReplyBinding({
        wecomBotId: BOT,
        externalId: shared.conversation.externalId,
        deliveryId: id,
        reqId: id,
        createdAt: 9000
      })
    }
    await drainer.drain(BOT)
    expect(frames.map((f) => f.reqId)).toEqual(['049', '100'])
    expect(sent.size).toBe(3)
    drainer.stop()
  })

  it('retains a paused reply beyond the refusal limit and sends it once on resume', async () => {
    const { drainer, store, frames, sent, defer } = createDrainer([row()])
    store.rememberReplyBinding({
      wecomBotId: BOT,
      externalId: `${BOT}:single:${OWNER}`,
      deliveryId: 'msg-1',
      reqId: 'req',
      createdAt: 9000
    })
    defer(true)
    for (let n = 0; n <= MAX_DELIVERY_ATTEMPTS; n++) {
      await drainer.drain(BOT)
    }
    expect(frames).toHaveLength(0)
    expect(sent.size).toBe(0)
    defer(false)
    await drainer.drain(BOT)
    expect(frames).toHaveLength(1)
    expect(sent.size).toBe(1)
    drainer.stop()
  })

  it('retries settlement after a journal failure without sending the acknowledged reply twice', async () => {
    const { drainer, store, frames, journal, sent } = createDrainer([row()])
    const externalId = `${BOT}:single:${OWNER}`
    store.rememberReplyBinding({
      wecomBotId: BOT,
      externalId,
      deliveryId: 'msg-1',
      reqId: 'req',
      createdAt: 9000
    })
    vi.spyOn(journal, 'sent').mockRejectedValueOnce(new Error('offline'))
    await drainer.drain(BOT)
    await drainer.drain(BOT)
    expect(sent.size).toBe(1)
    expect(frames).toHaveLength(1)
    drainer.stop()
  })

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

  it('stops sending after the attempt cap and never claims the reply was delivered', async () => {
    const { drainer, store, sent, attempts, refuse } = createDrainer([row()])
    store.rememberReplyBinding({
      wecomBotId: BOT,
      externalId: `${BOT}:single:${OWNER}`,
      deliveryId: 'msg-1',
      reqId: 'callback_msg-1',
      createdAt: 9_000
    })
    refuse(true)

    // Each drain retries the owed row once; past the cap the row is given up on.
    for (let round = 0; round < MAX_DELIVERY_ATTEMPTS + 3; round += 1) {
      await drainer.drain(BOT)
    }
    const capped = attempts()
    expect(capped).toBe(MAX_DELIVERY_ATTEMPTS)
    expect(sent.size).toBe(0)
    expect(store.getReplyBinding(`${BOT}:single:${OWNER}`, 'msg-1')).not.toBeNull()

    // Further rounds, and the retry timer firing, must not add another attempt.
    for (let round = 0; round < 3; round += 1) {
      await drainer.drain(BOT)
    }
    expect(attempts()).toBe(capped)
    drainer.stop()
    store.close()
  })

  it('does not re-arm its retry timer after stop(), even for a bot never cleared', async () => {
    const store = new WeComStateStore(':memory:')
    store.rememberReplyBinding({
      wecomBotId: BOT,
      externalId: `${BOT}:single:${OWNER}`,
      deliveryId: 'msg-1',
      reqId: 'callback_msg-1',
      createdAt: 9_000
    })
    let releaseRead: ((rows: JournalConnectorReplyRow[]) => void) | undefined
    let reads = 0
    let sends = 0
    const journal: ConnectorReplyJournal = {
      read: async () => [],
      readOwed: async () => {
        reads += 1
        if (reads === 1) {
          return new Promise<JournalConnectorReplyRow[]>((resolve) => {
            releaseRead = resolve
          })
        }
        return []
      },
      fillOutcomes: async () => true,
      sent: async () => undefined
    }
    const drainer = new WeComReplyDrainer({
      stateStore: store,
      replyJournal: () => journal,
      send: async () => {
        sends += 1
        throw new Error('wecom_not_connected')
      },
      listBotIds: () => [BOT],
      now: () => 10_000,
      retryBaseMs: 1_000
    })

    vi.useFakeTimers()
    try {
      const running = drainer.drain(BOT)
      // The first outbox read is out; stop while it is still awaiting the journal.
      while (!releaseRead) {
        await Promise.resolve()
      }
      drainer.stop()
      releaseRead([row()])
      await running
      const atStop = { reads, sends }

      // A retry armed after stop() would read the outbox again once its backoff elapsed.
      await vi.advanceTimersByTimeAsync(5_000)
      expect({ reads, sends }).toEqual(atStop)
      expect(reads).toBe(1)
    } finally {
      vi.useRealTimers()
      drainer.stop()
      store.close()
    }
  })

  it('leaves a new drainer after stop() fully able to drain, so a restart still answers', async () => {
    const stopped = createDrainer([row()])
    stopped.drainer.stop()
    stopped.store.close()

    const next = createDrainer([row()])
    next.store.rememberReplyBinding({
      wecomBotId: BOT,
      externalId: `${BOT}:single:${OWNER}`,
      deliveryId: 'msg-1',
      reqId: 'callback_msg-1',
      createdAt: 9_000
    })

    await next.drainer.drain(BOT)

    expect(next.sent.size).toBe(1)
    next.drainer.stop()
    next.store.close()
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
