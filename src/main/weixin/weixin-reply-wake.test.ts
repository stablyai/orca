import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { FakeWeixinServer } from './__tests__/fake-weixin-server'
import { WeixinBridge } from './weixin-bridge'
import { weixinDeliveryId } from './weixin-addressing'
import { WeixinProtocolClient } from './weixin-protocol-client'
import { weixinReplyAccount } from './weixin-reply-drain'
import { WeixinStateStore } from './weixin-state-store'

const NOW = 1_700_000_000_000
const ILINK_BOT_ID = 'ilink-1'
const EXTERNAL_ID = 'weixin:ilink-1:wxid_owner'
const DELIVERY = weixinDeliveryId(ILINK_BOT_ID, 'm:501')

function owedAnswer(prose: string): JournalConnectorReplyRow {
  return {
    account: weixinReplyAccount(ILINK_BOT_ID),
    deliveryId: DELIVERY,
    conversation: { source: 'weixin', externalId: EXTERNAL_ID },
    sessionId: 's-1',
    epoch: 'e-1',
    messageId: 'm-1',
    queued: false,
    fill: { answerDeliveryId: DELIVERY, outcome: 'answered', prose, filledAt: NOW }
  }
}

describe('WeixinBridge reply drain', () => {
  const cleanups: (() => void | Promise<void>)[] = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!()
    }
  })

  async function harness() {
    const fake = new FakeWeixinServer()
    const baseUrl = await fake.start()
    cleanups.push(() => fake.close())
    const dir = mkdtempSync(join(tmpdir(), 'weixin-wake-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const stateStore = new WeixinStateStore(join(dir, 'state.json'), { persistDebounceMs: 0 })
    await stateStore.load()
    await stateStore.bindReply(ILINK_BOT_ID, {
      externalId: EXTERNAL_ID,
      messageKey: 'm:501',
      userId: 'wxid_owner',
      contextToken: 'ctx-1',
      boundAt: NOW - 1_000,
      messageId: 501
    })
    const owed: JournalConnectorReplyRow[] = []
    const acked: string[] = []
    // A page is fixed at the moment it is read: a fill after that is on the next page, not this one.
    let held: (() => void) | null = null
    let holdNextPage = false
    const journal: ConnectorReplyJournal = {
      read: async () => [],
      fillOutcomes: async () => false,
      readOwed: async () => {
        const page = [...owed]
        if (!holdNextPage) {
          return page
        }
        holdNextPage = false
        await new Promise<void>((resolve) => {
          held = resolve
        })
        // The page this read took, fixed before the fill that landed while it waited.
        return page
      },
      sent: async (keys) => {
        for (const key of keys) {
          acked.push(key.deliveryId)
          const index = owed.findIndex((entry) => entry.deliveryId === key.deliveryId)
          if (index !== -1) {
            owed.splice(index, 1)
          }
        }
      }
    }
    let client: WeixinProtocolClient | null = new WeixinProtocolClient({
      baseUrl,
      token: 'fake-token',
      allowLoopbackBase: true
    })
    const bridge = new WeixinBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the drain never calls the seam
      seam: () => null as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the drain never calls the host
      host: () => ({}) as never,
      stateStore,
      getClient: () => client,
      getAccount: () => null,
      listAccountIds: () => [ILINK_BOT_ID],
      getBotForAccount: () => null,
      replyJournal: () => journal,
      retryDelayMs: 20,
      now: () => NOW
    })
    cleanups.push(() => bridge.stopWatching())
    return {
      fake,
      bridge,
      owed,
      acked,
      /** The next page read blocks until `releaseRead`, so a fill can land mid-drain. */
      holdRead: () => {
        holdNextPage = true
      },
      readHeld: () => held !== null,
      releaseRead: () => {
        const release = held
        held = null
        release?.()
      },
      /** The account left: its client is gone, as a disconnect leaves it. */
      dropClient: () => {
        client = null
      },
      sendAttempts: () =>
        fake.recordedCalls().filter((call) => call.path === '/ilink/bot/sendmessage').length
    }
  }

  it('repeats a drain whose wake arrived while it was reading the outbox', async () => {
    const h = await harness()
    h.holdRead()
    // The turn ends with nothing owed; this drain's page is read now.
    const first = h.bridge.drainReplies(ILINK_BOT_ID)
    await vi.waitFor(() => expect(h.readHeld()).toBe(true))

    // The answer's row fills during that read, and its wake lands on the run already going.
    h.owed.push(owedAnswer('It is green.'))
    const late = h.bridge.drainReplies(ILINK_BOT_ID)
    h.releaseRead()
    await Promise.all([first, late])

    await vi.waitFor(() => expect(h.acked).toEqual([DELIVERY]))
    expect(h.fake.sentMessages()).toMatchObject([
      { toUserId: 'wxid_owner', text: 'It is green.', contextToken: 'ctx-1' }
    ])
  })

  it('retries an answer the API refused, and posts it exactly once', async () => {
    const h = await harness()
    h.owed.push(owedAnswer('Exactly once.'))
    h.fake.failNext('sendmessage', { kind: 'http', status: 500 })

    await h.bridge.drainReplies(ILINK_BOT_ID)
    // The refused attempt left the row owed: nothing was acked and the API saw one failed call.
    expect(h.acked).toEqual([])
    expect(h.fake.sentMessages()).toEqual([])

    // Its own retry posts it, without a second message or another wake.
    await vi.waitFor(() => expect(h.acked).toEqual([DELIVERY]))
    expect(h.fake.sentMessages().map((sent) => sent.text)).toEqual(['Exactly once.'])
    expect(h.owed).toEqual([])
  })

  it('keeps no retry chain for an account that left', async () => {
    const warns = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const h = await harness()
      h.owed.push(owedAnswer('A disconnected account owes nothing.'))
      h.fake.failNext('sendmessage', { kind: 'http', status: 500 })
      await h.bridge.drainReplies(ILINK_BOT_ID)
      expect(h.sendAttempts()).toBe(1)
      // The refusal armed one retry, which is right while the account still stands.
      warns.mockClear()

      // Disconnect: the client goes, and the host tells the bridge its account is gone.
      h.dropClient()
      h.bridge.stopAccount(ILINK_BOT_ID)
      // ast-grep-ignore: test-no-real-time-wait -- proving a cleared retry needs a quiet window
      await new Promise((resolve) => setTimeout(resolve, 150))
      expect(h.sendAttempts()).toBe(1)
      expect(warns.mock.calls.filter(([line]) => String(line).includes('weixin-bridge'))).toEqual(
        []
      )
    } finally {
      warns.mockRestore()
    }
  })

  it('arms no retry when the host stops during a run', async () => {
    const warns = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const h = await harness()
      h.owed.push(owedAnswer('The host stopped mid-run.'))
      h.fake.failNext('sendmessage', { kind: 'http', status: 500 })
      const inFlight = h.bridge.drainReplies(ILINK_BOT_ID)
      warns.mockClear()
      // A stop clears every timer; the run still holding a refused answer must not arm one again.
      h.dropClient()
      h.bridge.stopWatching()
      await inFlight
      expect(h.sendAttempts()).toBe(1)

      // ast-grep-ignore: test-no-real-time-wait -- a re-armed retry would fire inside this window
      await new Promise((resolve) => setTimeout(resolve, 150))
      expect(h.sendAttempts()).toBe(1)
      expect(warns.mock.calls.filter(([line]) => String(line).includes('weixin-bridge'))).toEqual(
        []
      )
    } finally {
      warns.mockRestore()
    }
  })
})
