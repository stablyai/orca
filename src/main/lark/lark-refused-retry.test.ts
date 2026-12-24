// Which Lark refusals end an owed reply, and how often one that may still pass is tried again.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeFakeJournal } from './__tests__/fake-reply-journal'
import { larkReplyAccount } from './lark-message-text'
import { LarkReplyDrainer } from './lark-reply-drainer'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP = 'cli_a1b2c3d4e5f60001'
const HOUR = 60 * 60_000

let stop = () => {}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Replies owed to chats, each refused with its chat's code until that is removed; 0 is a lost connection. */
function owe(codes: Map<string, number>) {
  const { rows, journal } = makeFakeJournal()
  const tries: string[] = []
  const owed = (chat: string) =>
    void rows.push({
      account: larkReplyAccount(APP),
      deliveryId: chat,
      conversation: { source: 'lark', externalId: `${APP}:${chat}` },
      sessionId: 's1',
      epoch: 'e1',
      messageId: chat,
      queued: false,
      fill: { outcome: 'answered', prose: 'Done', answerDeliveryId: chat, filledAt: 1 }
    })
  ;[...codes.keys()].forEach(owed)
  const fetchImpl: typeof fetch = async (url, init) => {
    if (String(url).includes('/auth/')) {
      return Response.json({ code: 0, tenant_access_token: 't', expire: 7_200_000 })
    }
    const chat: string = JSON.parse(String(init?.body)).receive_id
    tries.push(chat)
    const code = codes.get(chat)
    if (code === 0) {
      throw new TypeError('fetch failed')
    }
    return code
      ? Response.json({ code, msg: 'refused' }, { status: 400 })
      : Response.json({ code: 0, data: { message_id: `om_${chat}` } })
  }
  const stateStore = new LarkStateStore(':memory:')
  const client = new LarkRestClient({
    appId: APP,
    appSecret: 'sec_test_1',
    region: 'feishu',
    fetchImpl
  })
  const drainer = new LarkReplyDrainer({
    stateStore,
    getClient: () => client,
    listConnectedAppIds: () => [APP],
    getBotNameForApp: () => 'Scout',
    replyJournal: () => journal,
    replyInThreadDisabled: new Set(),
    recallStatusCard: async () => {}
  })
  stop = () => {
    drainer.stop()
    stateStore.close()
  }
  return { tries, owed, drain: () => drainer.drain(APP), left: () => rows.map((r) => r.deliveryId) }
}

it('gives up only on refusals that Lark documents as final for the message or its chat', async () => {
  const final = [230019, 230022, 230025, 230028, 230029, 230034, 230038, 230050, 230054, 230075]
  const mayPass = [230004, 230006, 230018, 230020, 230027, 230035, 230036, 230049, 230053]
  const { drain, left } = owe(new Map([...final, ...mayPass].map((code) => [`oc_${code}`, code])))
  await drain()
  expect(left()).toEqual(mayPass.map((code) => `oc_${code}`))
})

it('keeps a refused reply, tries it ever less often, and does not slow other replies down', async () => {
  const codes = new Map([['oc_muted', 230018]])
  const { tries, owed, drain, left } = owe(codes)
  await drain()
  await vi.advanceTimersByTimeAsync(24 * HOUR)
  expect(tries.length).toBeLessThan(70)

  codes.set('oc_offline', 0)
  owed('oc_offline')
  await drain()
  codes.delete('oc_offline')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(left()).toEqual(['oc_muted'])

  codes.delete('oc_muted')
  await vi.advanceTimersByTimeAsync(HOUR)
  expect(left()).toEqual([])
})
