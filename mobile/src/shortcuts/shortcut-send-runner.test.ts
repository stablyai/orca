import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as z from 'zod'

const saved = vi.hoisted((): { sends: Record<string, unknown>[]; locked: boolean } => ({
  sends: [],
  locked: false
}))
const storage = vi.hoisted(() => new Map<string, string>())

vi.mock('../../modules/orca-shortcuts/src/index', () => ({
  OrcaShortcuts: {
    pendingSends: () => JSON.stringify(saved.sends),
    noteTry: (id: string, sessionId: string | null, queued: boolean | null) => {
      if (saved.locked) {
        throw new Error('locked')
      }
      const tried = { triedSessionId: sessionId ?? undefined, triedQueued: queued ?? undefined }
      saved.sends = saved.sends.map((send) => (send.id === id ? { ...send, ...tried } : send))
    },
    finishSend: (id: string) => {
      if (saved.locked) {
        throw new Error('locked')
      }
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

import { AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { mutateStoredHosts } from '../host-catalog/host-list-mutation-queue'
import { publishHostBots } from '../bots/core/host-bot-store'
import type { PhoneBot } from '../bots/core/host-bots-operations'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { markRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import type { SendRequestOptions } from '../transport/rpc/unvalidated-rpc-request-port'
import { refreshShortcutSends } from './pending-shortcut-sends'
import { createShortcutHomeOpens } from './shortcut-home-opens'
import { startShortcutSendRunner } from './shortcut-send-runner'

const DAY = 24 * 60 * 60 * 1000
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a send reads only a listed bot's id.
const BOTS = [{ id: 'ada' }, { id: 'bea' }] as PhoneBot[]
const openParams = z.object({ botId: z.string() })
const sendParams = z.object({
  envelope: z.object({ clientOperationId: z.string(), payloadFingerprint: z.string() }),
  body: z.object({ blocks: z.tuple([z.object({ text: z.string() })]) })
})
type Heard =
  | 'taken'
  | 'lost'
  | 'receipt-unread'
  | 'withdrawn'
  | 'rejected'
  | 'unconfirmed'
  | 'not-ready'
type Received = { text: string; operation: string; fingerprint: string }

function queue(botId: string, text: string, pairedHostId = 'mac'): void {
  saved.sends.push({
    id: randomUUID(),
    bot: {
      id: botId,
      pairedHostId,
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
  const capabilities: string[] = []
  const homeOf = (botId: string) => `home-${botId}`
  const host = {
    client,
    received,
    answer,
    capabilities,
    homeOf,
    conflict: 'operationIdReused',
    opened: 0
  }
  const ok = (result: unknown): RpcResponse => ({
    id: 'rpc',
    ok: true,
    result,
    _meta: { runtimeId: 'test' }
  })
  client.sendRequest = async (method: string, params?: unknown, options?: SendRequestOptions) => {
    options?.beforeSend?.()
    if (method === 'status.get') {
      return ok({ capabilities: host.capabilities })
    }
    if (method === 'bots.chat.open') {
      host.opened += 1
      return ok({ sessionId: host.homeOf(openParams.parse(params).botId) })
    }
    const send = sendParams.parse(params)
    const { clientOperationId: operation, payloadFingerprint: fingerprint } = send.envelope
    const [{ text }] = send.body.blocks
    const first = received.find((earlier) => earlier.operation === operation)
    received.push({ text, operation, fingerprint })
    if (first && first.fingerprint !== fingerprint) {
      const details = { reason: host.conflict }
      const refusal = { code: 'agent_session_operation_conflict', message: 'conflict', details }
      return ok({ ok: false, refusal })
    }
    const heard = await host.answer(text)
    if (heard === 'lost') {
      throw markRpcDeliveryUnknown(new Error('timed out'))
    }
    if (heard === 'receipt-unread') {
      const refusal = { code: 'agent_session_operation_unknown', message: 'outcome unknown' }
      return ok({ ok: false, refusal })
    }
    if (heard === 'not-ready') {
      const refusal = { code: 'agent_session_not_attached', message: 'not ready' }
      return ok({ ok: false, refusal })
    }
    if (heard === 'withdrawn') {
      const queued = { messageId: operation, position: 0, state: 'withdrawn' }
      return ok({ ok: true, replayed: true, value: { clientMessageId: operation, queued } })
    }
    const submission = {
      dispatchState: heard === 'taken' ? 'accepted' : 'rejected',
      reason: null,
      ...(heard === 'unconfirmed' ? { rejection: { kind: 'unconfirmed' } } : {})
    }
    return ok({ ok: true, replayed: false, value: { clientMessageId: operation, submission } })
  }
  return host
}

let stop = () => {}

function run(
  host: ReturnType<typeof computer>,
  homesOpened: string[] = [],
  start = startShortcutSendRunner
) {
  const finished: string[] = []
  const homes = createShortcutHomeOpens({
    open: (send, _current, opened) => {
      homesOpened.push(send.text)
      opened(true)
    },
    onScreen: () => null
  })
  stop = start({
    openHome: homes.open,
    client: () => host.client,
    isConnected: () => true,
    subscribeHost: () => () => {},
    waiting: homes.waiting,
    finished: (send, outcome) => {
      finished.push(`${send.text.slice(0, 20)}: ${outcome.kind}`)
    }
  })
  return finished
}

const listBots = (hostId = 'mac') =>
  publishHostBots(`${hostId}\nlocal`, { bots: [...BOTS], hideBotCreated: false })

const paired = {
  id: 'mac',
  name: 'Test Mac',
  endpoint: 'ws://10.0.0.2:6768',
  publicKeyB64: 'a2V5',
  lastConnected: 0
}

beforeEach(async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 18) })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  saved.sends = []
  saved.locked = false
  refreshShortcutSends()
  await mutateStoredHosts(() => [paired])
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
  vi.setSystemTime(Date.now() + DAY + 1000)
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
  host.client.sendRequest = async (...args: Parameters<typeof sendRequest>) => {
    if (args[0] === 'bots.chat.open') {
      await opened.promise
    }
    return sendRequest(...args)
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

it('should not ask a removed computer for a Home Chat once the connection is up', async () => {
  const host = computer()
  const connect = holdHomeChat(host)
  const finished = run(host)
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(0)
  await mutateStoredHosts(() => [])
  connect()
  await vi.advanceTimersByTimeAsync(0)
  expect(host.opened).toBe(0)
  expect(finished).toEqual(['hello: unpaired'])
})

it.each([
  ['gains', [], [AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY]],
  ['loses', [AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY], []]
])('should retry the same request when the computer %s its message queue', async (_, was, now) => {
  const host = computer(() => (host.received.length > 1 ? 'taken' : 'lost'))
  host.capabilities = was
  run(host)
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(0)
  stop()
  host.capabilities = now
  const finished = run(host)
  refreshShortcutSends()
  await vi.advanceTimersByTimeAsync(0)
  expect(finished).toEqual(['hello: delivered'])
  expect(host.received[1]).toEqual(host.received[0])
})

it('should still send a message an older build saved after a lost answer', async () => {
  const host = computer()
  const finished = run(host)
  queue('ada', 'hello')
  saved.sends = saved.sends.map((send) => ({ ...send, triedSessionId: 'home-ada' }))
  refreshShortcutSends()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(host.received).toHaveLength(1)
  expect(finished).toEqual(['hello: delivered'])
})

/** A lost first try, saved as an older build did: without its queue choice. */
async function loseOlderTry(host: ReturnType<typeof computer>, was: string[], now: string[]) {
  host.capabilities = was
  run(host)
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(0)
  stop()
  saved.sends = saved.sends.map((send) => ({ ...send, triedQueued: undefined }))
  refreshShortcutSends()
  host.capabilities = now
  const finished = run(host)
  await vi.advanceTimersByTimeAsync(0)
  return finished
}

it.each([
  ['gained', [], [AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY]],
  ['lost', [AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY], []]
])(
  'should repeat an older build’s request when the computer %s its message queue',
  async (_, was, now) => {
    const host = computer(() => (host.received.length > 1 ? 'taken' : 'lost'))
    const finished = await loseOlderTry(host, was, now)
    expect(finished).toEqual(['hello: delivered'])
    expect(host.received).toHaveLength(3)
    expect(host.received[2]).toEqual(host.received[0])
  }
)

it('should remember the choice the computer knows when that answer is lost too', async () => {
  const host = computer(() => (host.received.length > 3 ? 'taken' : 'lost'))
  const finished = await loseOlderTry(host, [], [AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(finished).toEqual(['hello: delivered'])
  expect(host.received).toHaveLength(4)
  expect(host.received[3]).toEqual(host.received[0])
})

it('should not ask again when the refusal does not say the computer has the message', async () => {
  const host = computer(() => 'lost')
  host.conflict = 'fingerprintMismatch'
  const finished = await loseOlderTry(host, [], [AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY])
  expect(finished).toEqual(['hello: maybe-sent'])
  expect(host.received).toHaveLength(2)
})

it('should say it may have been sent when the computer could not confirm it', async () => {
  const host = computer(() => 'unconfirmed')
  const finished = run(host)
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(0)
  expect(finished).toEqual(['hello: maybe-sent'])
})

it.each([
  ['unpaired', []],
  ['unpaired and paired again', [{ ...paired, pairingId: 'again' }]]
])('should not send when the computer is %s just before the message goes', async (_when, after) => {
  const host = computer()
  const connection = Promise.withResolvers<void>()
  const sendRequest = host.client.sendRequest
  // As a send that waits for the computer to connect.
  host.client.sendRequest = async (...args: Parameters<typeof sendRequest>) => {
    if (args[0] === 'agentSession.send') {
      await connection.promise
    }
    return sendRequest(...args)
  }
  const finished = run(host)
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(0)
  await mutateStoredHosts(() => [])
  await mutateStoredHosts(() => after)
  connection.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(host.received).toEqual([])
  expect(finished).toEqual(['hello: unpaired'])
})

it('should still send a message to a new Home Chat when its first try never went', async () => {
  const host = computer()
  const connection = Promise.withResolvers<void>()
  const { sendRequest } = host.client
  host.client.sendRequest = async (...args: Parameters<typeof sendRequest>) => {
    if (args[0] === 'agentSession.send') {
      await connection.promise
    }
    return sendRequest(...args)
  }
  run(host)
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(0)
  stop()
  connection.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(host.received).toEqual([])
  host.homeOf = () => 'new-home'
  refreshShortcutSends()
  const finished = run(host)
  await vi.advanceTimersByTimeAsync(0)
  expect(finished).toEqual(['hello: delivered'])
})

it('should not send a message from before its computer was removed when it is paired again', async () => {
  const host = computer(() => 'not-ready')
  const finished = run(host)
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(0)
  await mutateStoredHosts(() => [])
  await mutateStoredHosts(() => [{ ...paired, pairingId: 'again' }])
  host.answer = () => 'taken'
  await vi.advanceTimersByTimeAsync(60_000)
  expect(host.received).toHaveLength(1)
  expect(finished).toEqual(['hello: unpaired'])
})

it('should not open a Home Chat on a computer removed while its bots were being read', async () => {
  await mutateStoredHosts(() => [{ ...paired, id: 'unread' }])
  const host = computer()
  const homesOpened: string[] = []
  const finished = run(host, homesOpened)
  queue('ada', 'hello', 'unread')
  await vi.advanceTimersByTimeAsync(0)
  await mutateStoredHosts(() => [])
  listBots('unread')
  await vi.advanceTimersByTimeAsync(0)
  expect(host.opened).toBe(0)
  expect(homesOpened).toEqual([])
  expect(finished).toEqual(['hello: unpaired'])
})

it('should keep a newer try’s record when an older run hears its own was refused', async () => {
  const older = Promise.withResolvers<Heard>()
  const host = computer(() => (host.received.length > 1 ? 'lost' : older.promise))
  run(host)
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(0)
  stop()
  run(host)
  refreshShortcutSends()
  await vi.advanceTimersByTimeAsync(0)
  older.resolve('not-ready')
  await vi.advanceTimersByTimeAsync(0)
  expect(host.received).toHaveLength(2)
  expect(saved.sends).toMatchObject([{ triedSessionId: 'home-ada' }])
})

it.each([['queued while the first is unanswered'], ['saved at the next launch']])(
  'should not open Home for a second message when it was %s and goes out later',
  async (when) => {
    const first = Promise.withResolvers<Heard>()
    const host = computer(() => (host.received.length > 1 ? 'taken' : first.promise))
    let homesOpened: string[] = []
    let finished = run(host, homesOpened)
    queue('ada', 'first')
    await vi.advanceTimersByTimeAsync(1_000)
    queue('ada', 'second')
    if (when === 'saved at the next launch') {
      stop()
      homesOpened = []
      host.received.length = 0
      finished = run(host, homesOpened)
      refreshShortcutSends()
      await vi.advanceTimersByTimeAsync(0)
    }
    first.resolve('lost')
    await vi.advanceTimersByTimeAsync(0)
    expect(finished).toEqual([])
    expect(homesOpened).toEqual(['first'])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(finished).toEqual(['first: delivered', 'second: delivered'])
    expect(homesOpened).toEqual(['first'])
  }
)

it('should not let a message go when its try cannot be saved first', async () => {
  const host = computer()
  const finished = run(host)
  saved.locked = true
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(0)
  expect(host.received).toEqual([])
  saved.locked = false
  await vi.advanceTimersByTimeAsync(60_000)
  expect(host.received).toHaveLength(1)
  expect(finished).toEqual(['hello: delivered'])
})

/** The next launch: what was held in memory goes, the saved queue and paired computers stay. */
async function relaunch() {
  stop()
  vi.resetModules()
  const [runner, pending, bots] = await Promise.all([
    import('./shortcut-send-runner'),
    import('./pending-shortcut-sends'),
    import('../bots/core/host-bot-store')
  ])
  return {
    start: runner.startShortcutSendRunner,
    refresh: pending.refreshShortcutSends,
    listBots: () => bots.publishHostBots('mac\nlocal', { bots: [...BOTS], hideBotCreated: false })
  }
}

it('should not say a message was not sent until that is saved when the phone is locked', async () => {
  const host = computer()
  const finished = run(host)
  publishHostBots('mac\nlocal', { bots: [BOTS[1]], hideBotCreated: false })
  saved.locked = true
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(finished).toEqual([])
  saved.locked = false
  refreshShortcutSends()
  await vi.advanceTimersByTimeAsync(0)
  expect(finished).toEqual(['hello: bot-gone'])
  expect(saved.sends).toEqual([])
  expect(host.received).toEqual([])
})

it('should not report a message as not sent when that is not saved before a restart', async () => {
  const host = computer()
  const before = run(host)
  publishHostBots('mac\nlocal', { bots: [BOTS[1]], hideBotCreated: false })
  saved.locked = true
  queue('ada', 'hello')
  await vi.advanceTimersByTimeAsync(0)
  const next = await relaunch()
  saved.locked = false
  next.listBots()
  const after = run(host, [], next.start)
  next.refresh()
  await vi.advanceTimersByTimeAsync(0)
  expect([...before, ...after]).not.toContain('hello: bot-gone')
  expect(after).toEqual(['hello: delivered'])
})
