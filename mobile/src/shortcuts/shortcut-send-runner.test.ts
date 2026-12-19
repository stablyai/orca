import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as z from 'zod'

const saved = vi.hoisted((): { sends: Record<string, unknown>[] } => ({ sends: [] }))
const storage = vi.hoisted(() => new Map<string, string>())

vi.mock('../../modules/orca-shortcuts/src/index', () => ({
  OrcaShortcuts: {
    pendingSends: () => JSON.stringify(saved.sends),
    noteTry: (id: string, sessionId: string | null) => {
      saved.sends = saved.sends.map((send) =>
        send.id === id ? { ...send, triedSessionId: sessionId ?? undefined } : send
      )
    },
    finishSend: (id: string) => {
      saved.sends = saved.sends.filter((send) => send.id !== id)
    }
  }
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void storage.set(key, value),
    multiGet: async (keys: string[]) => keys.map((key) => [key, storage.get(key) ?? null])
  }
}))
// The keychain gives nothing up, as before a phone is first unlocked.
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
  getItemAsync: async () => {
    throw new Error('interaction not allowed')
  }
}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

import { publishHostBots } from '../bots/host-bot-store'
import type { PhoneBot } from '../bots/host-bots-operations'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { markRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import { refreshShortcutSends } from './pending-shortcut-sends'
import { startShortcutSendRunner } from './shortcut-send-runner'

const START = Date.UTC(2026, 11, 18)
const DAY = 24 * 60 * 60 * 1000
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a send reads only a listed bot's id.
const BOTS = [{ id: 'ada' }, { id: 'bea' }] as PhoneBot[]
const openParams = z.object({ botId: z.string() })
const sendParams = z.object({
  envelope: z.object({ clientOperationId: z.string() }),
  body: z.object({ blocks: z.tuple([z.object({ text: z.string() })]) })
})
type Heard = 'taken' | 'lost' | 'receipt-unread' | 'withdrawn' | 'rejected'
type Received = { text: string; operation: string }

function queue(botId: string, text: string): void {
  saved.sends.push({
    id: randomUUID(),
    bot: {
      id: botId,
      pairedHostId: 'mac',
      executionHostId: 'local',
      botId,
      name: botId,
      computerName: 'Test Mac',
      folderWorkspaceId: `folder-${botId}`,
      initial: 'A'
    },
    text,
    createdAt: Date.now()
  })
  refreshShortcutSends()
}

/** A computer that records each send it is given; `answer` decides what the phone hears back. */
function computer(answer: (text: string) => Heard | Promise<Heard> = () => 'taken') {
  const client = createFakeRpcClient()
  const received: Received[] = []
  const host = { client, received, answer, homeOf: (botId: string) => `home-${botId}` }
  const ok = (result: unknown): RpcResponse => ({
    id: 'rpc',
    ok: true,
    result,
    _meta: { runtimeId: 'test' }
  })
  client.sendRequest = async (method: string, params?: unknown) => {
    if (method === 'status.get') {
      return ok({ capabilities: [] })
    }
    if (method === 'bots.chat.open') {
      return ok({ sessionId: host.homeOf(openParams.parse(params).botId) })
    }
    const send = sendParams.parse(params)
    const operation = send.envelope.clientOperationId
    const [{ text }] = send.body.blocks
    received.push({ text, operation })
    const heard = await host.answer(text)
    if (heard === 'lost') {
      throw markRpcDeliveryUnknown(new Error('timed out'))
    }
    if (heard === 'receipt-unread') {
      const refusal = { code: 'agent_session_operation_unknown', message: 'outcome unknown' }
      return ok({ ok: false, refusal })
    }
    if (heard === 'withdrawn') {
      const queued = { messageId: operation, position: 0, state: 'withdrawn' }
      return ok({ ok: true, replayed: true, value: { clientMessageId: operation, queued } })
    }
    const submission = {
      dispatchState: heard === 'rejected' ? 'rejected' : 'accepted',
      reason: null
    }
    return ok({ ok: true, replayed: false, value: { clientMessageId: operation, submission } })
  }
  return host
}

let stop = () => {}

function run(host: ReturnType<typeof computer>) {
  const finished: string[] = []
  stop = startShortcutSendRunner({
    openHome: () => {},
    client: () => host.client,
    isConnected: () => true,
    subscribeHost: () => () => {},
    waiting: () => {},
    finished: (send, outcome) => {
      finished.push(`${send.text.slice(0, 20)}: ${outcome.kind}`)
    }
  })
  return finished
}

const listBots = () => publishHostBots('mac\nlocal', { bots: [...BOTS], hideBotCreated: false })

beforeEach(() => {
  vi.useFakeTimers({ now: START })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  saved.sends = []
  refreshShortcutSends()
  const paired = {
    id: 'mac',
    name: 'Test Mac',
    endpoint: 'ws://10.0.0.2:6768',
    publicKeyB64: 'a2V5',
    lastConnected: 0
  }
  storage.set('orca:hosts', JSON.stringify([paired]))
  listBots()
})

afterEach(() => {
  stop()
  vi.useRealTimers()
})

it('should not call a computer unpaired when its key cannot be read', async () => {
  const finished = run(computer())
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(0)
  expect(finished).toEqual(['hello: delivered'])
})

it('should give up at once when the message can never be taken', async () => {
  const finished = run(computer())
  queue('ada', 'x'.repeat(300 * 1024))
  queue('ada', 'next')
  await vi.advanceTimersByTimeAsync(0)
  expect(finished).toEqual(['xxxxxxxxxxxxxxxxxxxx: refused', 'next: delivered'])
})

it('should say it may have been sent when the Home Chat changed after a lost answer', async () => {
  const host = computer(() => 'lost')
  const finished = run(host)
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(0)
  host.homeOf = () => 'new-home'
  await vi.advanceTimersByTimeAsync(60_000)
  expect(host.received).toHaveLength(1)
  expect(finished).toEqual(['hello: maybe-sent'])
})

it('should say it may have been sent when a lost answer is a day old at the next launch', async () => {
  const host = computer(() => 'lost')
  run(host)
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(0)
  stop()
  vi.setSystemTime(START + DAY + 1000)
  const finished = run(host)
  refreshShortcutSends()
  await vi.advanceTimersByTimeAsync(0)
  expect(finished).toEqual(['hello: maybe-sent'])
})

it('should keep one bot’s messages in order without holding up another bot', async () => {
  const first = Promise.withResolvers<Heard>()
  const host = computer((text) => (text === 'first' ? first.promise : 'taken'))
  const finished = run(host)
  queue('ada', 'first')
  queue('ada', 'second')
  queue('bea', 'other')
  await vi.advanceTimersByTimeAsync(0)
  expect(host.received.map(({ text }) => text)).toEqual(['first', 'other'])
  first.resolve('taken')
  await vi.advanceTimersByTimeAsync(0)
  expect(finished).toEqual(['other: delivered', 'first: delivered', 'second: delivered'])
})

it('should retry under the same id when the bots were listed during the failed try', async () => {
  const host = computer()
  host.answer = () => {
    if (host.received.length > 1) {
      return 'taken'
    }
    listBots()
    return 'lost'
  }
  const finished = run(host)
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(5_000)
  expect(finished).toEqual(['hello: delivered'])
  expect(new Set(host.received.map(({ operation }) => operation)).size).toBe(1)
})

it('should keep the message when the computer cannot say whether it took it', async () => {
  const host = computer(() => (host.received.length > 1 ? 'taken' : 'receipt-unread'))
  const finished = run(host)
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(0)
  expect(finished).toEqual([])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(finished).toEqual(['hello: delivered'])
})

it('should say a message was withdrawn when it left the queue after a lost answer', async () => {
  const host = computer(() => (host.received.length > 1 ? 'withdrawn' : 'lost'))
  const finished = run(host)
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(finished).toEqual(['hello: withdrawn'])
})

/** Holds the computer's Home Chat reply until the returned function is called. */
function holdHomeChat(host: ReturnType<typeof computer>): () => void {
  const opened = Promise.withResolvers<void>()
  const sendRequest = host.client.sendRequest
  host.client.sendRequest = async (method: string, params?: unknown) => {
    if (method === 'bots.chat.open') {
      await opened.promise
    }
    return sendRequest(method, params)
  }
  return () => opened.resolve()
}

it('should not send when stopped while the Home Chat is opening', async () => {
  const host = computer()
  const openHomeChat = holdHomeChat(host)
  run(host)
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(0)
  stop()
  openHomeChat()
  await vi.advanceTimersByTimeAsync(0)
  expect(host.received).toEqual([])
  expect(saved.sends).toHaveLength(1)
})

it('should say a message was rejected when the retry after a lost answer finds that', async () => {
  const host = computer(() => (host.received.length > 1 ? 'rejected' : 'lost'))
  const finished = run(host)
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(finished).toEqual(['hello: rejected'])
})

it('should not send when the computer is unpaired while the Home Chat is opening', async () => {
  const host = computer()
  const openHomeChat = holdHomeChat(host)
  const finished = run(host)
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(0)
  storage.set('orca:hosts', '[]')
  openHomeChat()
  await vi.advanceTimersByTimeAsync(0)
  expect(host.received).toEqual([])
  expect(finished).toEqual(['hello: unpaired'])
})
