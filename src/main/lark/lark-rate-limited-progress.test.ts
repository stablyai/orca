// A rate-limited progress update must not hold the card its answer needs.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { dispatchLarkActivityPatch } from './lark-activity-patch'
import { buildSettledStatusCard } from './lark-cards'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'
import { patchLiveStatusCard } from './lark-status-card-patch'
import { buildLarkStatusCardUpdater } from './lark-status-card-updater'
import { bindStatusCardDrainerCallbacks, createLarkTurnUi } from './lark-status-cards'

const APP = 'cli_test_app_0001'
const CHAT = `${APP}:oc_chat_alpha`
const CARD = 'om_card_0001'
const MESSAGE = 'om_msg_0001'

const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init)

async function setup(resetSec?: number) {
  let limited = false
  const startedAt = Date.now()
  const patches: string[] = []
  const store = new LarkStateStore(':memory:')
  const client = new LarkRestClient({
    appId: APP,
    appSecret: 'secret',
    region: 'feishu',
    fetchImpl: async (url, init) => {
      if (String(url).includes('tenant_access_token')) {
        return json({ code: 0, tenant_access_token: 't', expire: 7200 })
      }
      if (init?.method !== 'PATCH') {
        return json({ code: 0, data: { message_id: CARD } })
      }
      const { content } = JSON.parse(String(init.body)) as { content: string }
      const line = /Reading [a-z]+/.exec(content)?.[0] ?? 'answer'
      patches.push(`${Date.now() - startedAt} ${limited ? 429 : 200} ${line}`)
      return limited
        ? json(
            { code: 99991400, msg: 'request trigger frequency limit' },
            {
              status: 429,
              headers: resetSec === undefined ? {} : { 'x-ogw-ratelimit-reset': `${resetSec}` }
            }
          )
        : json({ code: 0 })
    }
  })
  const turnUi = createLarkTurnUi({
    stateStore: store,
    getClient: () => client,
    replyInThreadDisabled: new Set(),
    now: Date.now,
    patchThrottleMs: 3_000
  })
  await turnUi.open({
    accountId: APP,
    externalId: CHAT,
    deliveryId: MESSAGE,
    meta: {
      appId: APP,
      botName: 'Kestrel',
      chatId: 'oc_chat_alpha',
      isGroup: false,
      inboundMessageId: MESSAGE
    }
  })
  return {
    patches,
    limit: (on: boolean) => (limited = on),
    progress: (text: string) =>
      void dispatchLarkActivityPatch({
        turns: turnUi.turns,
        externalId: CHAT,
        event: { text },
        now: Date.now,
        patchThrottleMs: 3_000,
        getClient: () => client,
        isWatching: () => true,
        patchCard: (c, appId, id, card) => patchLiveStatusCard(c, store, appId, id, card)
      }),
    answer: async () => {
      const claimed = await bindStatusCardDrainerCallbacks(turnUi, store).claimStatusCard(
        client,
        CHAT,
        [MESSAGE],
        'answer-1'
      )
      const update = buildLarkStatusCardUpdater(client, store, APP, 'answer-1', claimed, true)
      await update?.(buildSettledStatusCard({ kind: 'done' }))
      claimed?.release()
    },
    close: () => {
      turnUi.clearAccount()
      store.close()
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('finishes the card at once after a rate-limited update, and sends no update after it', async () => {
  const h = await setup(60)
  await vi.advanceTimersByTimeAsync(5_000)
  h.limit(true)
  h.progress('Reading notes')
  await vi.advanceTimersByTimeAsync(1_000)
  h.limit(false)
  void h.answer()
  await vi.advanceTimersByTimeAsync(300_000)
  expect(h.patches).toEqual(['5000 429 Reading notes', '6000 200 answer'])
  h.close()
})

it('sends only the newest line once the rate limit has reset', async () => {
  const h = await setup(20)
  await vi.advanceTimersByTimeAsync(5_000)
  h.limit(true)
  h.progress('Reading notes')
  await vi.advanceTimersByTimeAsync(5_000)
  h.progress('Reading reports')
  await vi.advanceTimersByTimeAsync(5_000)
  h.limit(false)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(h.patches).toEqual(['5000 429 Reading notes', '25000 200 Reading reports'])
  h.close()
})

it('backs off while the rate limit lasts, and still shows the line after it', async () => {
  const h = await setup()
  await vi.advanceTimersByTimeAsync(5_000)
  h.limit(true)
  h.progress('Reading notes')
  await vi.advanceTimersByTimeAsync(90_000)
  h.limit(false)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(h.patches.map((patch) => patch.split(' ').slice(0, 2).join(' '))).toEqual([
    '5000 429',
    '6000 429',
    '8000 429',
    '12000 429',
    '20000 429',
    '36000 429',
    '66000 429',
    '96000 200'
  ])
  h.close()
})
