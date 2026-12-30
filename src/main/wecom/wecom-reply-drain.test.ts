// One answer per group, even when two answers share a conversation; silent outcomes owe no answer.
import { describe, expect, it } from 'vitest'
import type {
  JournalConnectorReplyOutcome,
  JournalConnectorReplyRow
} from '#shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { WeComStateStore } from './wecom-state-store'
import { drainWecomOutbox } from './wecom-reply-drain'

const ACCOUNT = 'wecom:bot_1'
const EXTERNAL_ID = 'wecom:bot_1:u:u1'

const row = (
  deliveryId: string,
  fill?: { outcome: JournalConnectorReplyOutcome; prose?: string; answerDeliveryId: string }
): JournalConnectorReplyRow => ({
  account: ACCOUNT,
  deliveryId,
  conversation: { source: 'wecom', externalId: EXTERNAL_ID },
  sessionId: 'session_1',
  epoch: 'epoch_1',
  messageId: `m_${deliveryId}`,
  queued: false,
  ...(fill ? { fill: { ...fill, filledAt: 1 } } : {})
})

function setup(rows: JournalConnectorReplyRow[]) {
  const sent: string[] = []
  const delivered: { text: string; answerKey: string }[] = []
  const journal = {
    readOwed: async () => rows,
    sent: async (keys: { account: string; deliveryId: string }[]) => {
      sent.push(...keys.map((key) => key.deliveryId))
    }
  }
  const params = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the drain reads only owed rows and sent keys.
    journal: journal as unknown as ConnectorReplyJournal,
    wecomBotId: 'bot_1',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no place lookup is made in this drain.
    stateStore: {} as WeComStateStore,
    botName: 'Scout',
    isCurrent: () => true,
    isAbandoned: () => false,
    onFailure: () => undefined,
    deliver: async (_externalId: string, text: string, answerKey: string) => {
      delivered.push({ text, answerKey })
      return true
    },
    now: () => 1
  }
  return { params, sent, delivered }
}

describe('drainWecomOutbox', () => {
  it('acknowledges a quiet outcome without reporting a posted answer', async () => {
    const { params, sent, delivered } = setup([
      row('d1', { outcome: 'quiet', answerDeliveryId: 'a1' })
    ])
    expect(await drainWecomOutbox(params)).toEqual(new Set())
    expect(sent).toEqual(['d1'])
    expect(delivered).toEqual([])
  })

  it('gives each answer of one conversation its own delivery identity', async () => {
    const { params, sent, delivered } = setup([
      row('d1', { outcome: 'answered', prose: 'answer a', answerDeliveryId: 'a1' }),
      row('d2', { outcome: 'answered', prose: 'answer b', answerDeliveryId: 'a2' })
    ])
    expect(await drainWecomOutbox(params)).toEqual(new Set([EXTERNAL_ID]))
    expect(delivered.map((entry) => entry.text)).toEqual(['answer a', 'answer b'])
    expect(delivered[0]?.answerKey).not.toBe(delivered[1]?.answerKey)
    expect(new Set(sent)).toEqual(new Set(['d1', 'd2']))
  })
})
