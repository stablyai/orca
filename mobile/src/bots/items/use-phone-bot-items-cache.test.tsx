import { act } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import { makeTestBotItem } from '../../../../src/shared/bots/items/bot-item.test-fixture'
import {
  hookMount,
  settleQueryNotifications
} from '../../test-support/rpc-recording/react-mounting/hook-mount'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { hostBotsKey } from '../core/host-bots-read'
import { botItemsFamily, usePhoneBotItems, type PhoneBotItems } from './use-phone-bot-items'

const reply = (uids: number[], more: Record<string, unknown> = {}): RpcResponse => ({
  id: '1',
  ok: true,
  result: {
    items: uids.map((n) => makeTestBotItem(n, { status: 'planned' })),
    counts: {},
    seenEventId: 'e10',
    ...more
  }
})
const failure: RpcResponse = { id: '1', ok: false, error: { code: 'unavailable', message: 'x' } }

// Each request waits until the test answers it.
function hostPort() {
  const answers: ((response: RpcResponse) => void)[] = []
  const params: unknown[] = []
  const client: RpcClient = {
    sendRequest: (_method, sent) => {
      params.push(sent)
      return new Promise<RpcResponse>((resolve) => answers.push(resolve))
    },
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    getLastInboundAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  return {
    client,
    sent: () => answers.length,
    params,
    answer: async (response: RpcResponse) => {
      await act(async () => {
        answers.shift()!(response)
      })
    }
  }
}

let shown: PhoneBotItems
let scope = { hostKey: hostBotsKey('paired-1'), botId: 'bot-a' }
let port = hostPort()
const page = hookMount(() => {
  shown = usePhoneBotItems({
    client: port.client,
    hostKey: scope.hostKey,
    botId: scope.botId,
    chatIds: null,
    showing: true,
    reads: 0
  })
})
const uids = () => shown.read?.items.map((item) => item.uid) ?? null

afterEach(async () => {
  await page.unmount()
  scope = { hostKey: hostBotsKey('paired-1'), botId: 'bot-a' }
  port = hostPort()
})

it('reopening the panel shows the last list at once while one read refreshes it in place', async () => {
  page.mount()
  await port.answer(reply([1, 2]))

  // Closing the panel unmounts it; the same page document keeps its query cache.
  page.leave()
  page.mount()
  expect(uids()).toEqual(['uid-1', 'uid-2'])
  expect(port.sent()).toBe(1)
  expect(shown.landed).toBe(false)

  await port.answer(reply([1, 3]))
  expect(uids()).toEqual(['uid-1', 'uid-3'])
  expect(shown.landed).toBe(true)
})

it('keeps the cached list and reports the error when the refresh on reopen fails', async () => {
  page.mount()
  await port.answer(reply([1]))
  page.leave()
  page.mount()
  await port.answer(failure)
  expect(uids()).toEqual(['uid-1'])
  expect(shown.error).not.toBeNull()
  expect(shown.landed).toBe(false)
})

it.each([
  ['another paired host', { hostKey: hostBotsKey('paired-2'), botId: 'bot-a' }],
  ['a server the host relays', { hostKey: hostBotsKey('paired-1', 'ssh:box'), botId: 'bot-a' }],
  ['another bot', { hostKey: hostBotsKey('paired-1'), botId: 'bot-b' }]
])('never shows one list under %s', async (_name, other) => {
  page.mount()
  await port.answer(reply([1]))
  page.leave()
  scope = other
  page.mount()
  expect(shown.read).toBeNull()
})

it('reads summary rows and keeps item bodies off the phone even from an older host', async () => {
  page.mount()
  expect(port.params[0]).toMatchObject({ botId: 'bot-a', summary: true })
  const whole = makeTestBotItem(1, {
    description: 'body',
    doneMeans: 'done when',
    closeNote: 'note'
  })
  const stored = botItemsFamily.persist!.strip!({ items: [whole], counts: {}, seenEventId: 'e1' })
  expect(stored.items[0]).toMatchObject({ description: null, doneMeans: null, closeNote: null })
  expect(stored.items[0]?.title).toBe(whole.title)
})

it('moves the kept seen mark only forward, so a reopen does not dot rows already seen', async () => {
  page.mount()
  await port.answer(reply([1]))
  act(() => shown.noteSeen('e12'))
  await settleQueryNotifications()
  expect(shown.read?.seenEventId).toBe('e12')
  act(() => shown.noteSeen('e5'))
  await settleQueryNotifications()
  expect(shown.read?.seenEventId).toBe('e12')
  page.leave()
  page.mount()
  expect(shown.read?.seenEventId).toBe('e12')
})

it('keeps loaded Closed pages when only the seen mark moves', async () => {
  page.mount()
  await port.answer(reply([1], { nextClosedCursor: 'c1' }))
  let loading!: Promise<unknown>
  act(() => {
    loading = shown.loadMoreClosed!()
  })
  await port.answer({
    id: '1',
    ok: true,
    result: { items: [makeTestBotItem(9, { status: 'done' })], counts: {}, seenEventId: 'e10' }
  })
  await act(async () => {
    await loading
  })
  expect(shown.items.map((item) => item.uid)).toEqual(['uid-9'])

  act(() => shown.noteSeen('e12'))
  await settleQueryNotifications()
  expect(shown.read?.seenEventId).toBe('e12')
  expect(shown.items.map((item) => item.uid)).toEqual(['uid-9'])
  expect(port.sent()).toBe(0)
})
