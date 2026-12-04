import { createElement, useSyncExternalStore } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../../src/shared/bots/bot-item.test-fixture'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { PhoneBotItemFreshRead } from './use-phone-bot-item-view'

const app = vi.hoisted(() => ({
  state: 'active',
  listeners: new Set<(state: string) => void>()
}))
vi.mock('react-native', () => ({
  AppState: {
    get currentState() {
      return app.state
    },
    addEventListener: (_event: string, listener: (state: string) => void) => {
      app.listeners.add(listener)
      return { remove: () => app.listeners.delete(listener) }
    }
  }
}))

// A small host store: the hook must hear a bot record that lands after the item.
const store = vi.hoisted(() => ({
  entries: new Map<string, { bots: { id: string }[] }>(),
  listeners: new Set<() => void>()
}))
vi.mock('../host-bot-store', () => {
  const subscribe = (listener: () => void) => {
    store.listeners.add(listener)
    return () => store.listeners.delete(listener)
  }
  return {
    readHostBotsEntry: (key: string) => store.entries.get(key) ?? null,
    useHostBotsEntry: (key: string) =>
      useSyncExternalStore(subscribe, () => store.entries.get(key) ?? null)
  }
})

const sent = vi.hoisted((): { botId: string; uid: string }[] => [])
vi.mock('./phone-bot-item-marks', () => ({
  phoneBotTakesItemMarks: () => true,
  readPhoneBotItemMarks: () => undefined,
  readPhoneBotItemsSeen: () => 0,
  sendPhoneBotItemMark: async (_c: unknown, _h: string, botId: string, uid: string) => {
    sent.push({ botId, uid })
  }
}))

import { usePhoneMarkBotItemDisplayed } from './use-phone-mark-bot-item-displayed'

const client: RpcClient = createFakeRpcClient()
const item = makeTestBotItem(1, { status: 'needs_you', othersLastEventId: 'e9' })
const UID = item.uid
const landed = (status = item.status): PhoneBotItemFreshRead => ({
  hostKey: 'host',
  uid: UID,
  item: { ...item, status },
  readAt: 1
})
let renderer: ReactTestRenderer | undefined

function Harness({ read }: { read: PhoneBotItemFreshRead | null }) {
  usePhoneMarkBotItemDisplayed(client, 'host', UID, read)
  return null
}
const render = (read: PhoneBotItemFreshRead | null) => {
  act(() => {
    renderer = create(createElement(Harness, { read }))
  })
}
const rerender = (read: PhoneBotItemFreshRead | null) => {
  act(() => renderer!.update(createElement(Harness, { read })))
}
const listBot = () => {
  act(() => {
    store.entries.set('host', { bots: [{ id: item.owner.botId }] })
    store.listeners.forEach((listener) => listener())
  })
}
const foreground = () => {
  app.state = 'active'
  act(() => app.listeners.forEach((listener) => listener('active')))
}

beforeEach(() => {
  app.state = 'active'
})
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  store.entries.clear()
  sent.length = 0
})

it('reads the item once its bot is listed after it', () => {
  render(landed())
  expect(sent).toEqual([])
  listBot()
  expect(sent).toEqual([{ botId: item.owner.botId, uid: UID }])
})

it.each([
  ['closes', () => landed('done')],
  ['is gone', () => null]
])('drops a version waiting for the app once the item %s', (_label, after) => {
  listBot()
  app.state = 'background'
  render(landed())
  rerender(after())
  foreground()
  expect(sent).toEqual([])
})

it('reads a version waiting for the app once it is in front', () => {
  listBot()
  app.state = 'background'
  render(landed())
  foreground()
  expect(sent).toEqual([{ botId: item.owner.botId, uid: UID }])
})
