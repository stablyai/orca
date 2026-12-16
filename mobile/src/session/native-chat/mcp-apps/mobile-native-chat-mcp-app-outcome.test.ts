import { afterEach, expect, it } from 'vitest'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import {
  publishPageDeviceStore,
  type PageDeviceStore
} from '../../../mobile-web-shell/bridge/page-storage/page-device-store'
import { mobileMcpAppOutcome } from './mobile-native-chat-mcp-app-outcome'

function mount(rows: Map<string, string>, writable = true, loseDeleteReply = false) {
  const store: PageDeviceStore = {
    available: () => true,
    read: async (_, keys) => ({ status: 'ok', values: keys.map((key) => rows.get(key) ?? null) }),
    write: async (_, ops) => {
      if (!writable) {
        return { written: false, refusal: 'unavailable' }
      }
      for (const { key, value, expectedValue } of ops) {
        if (expectedValue !== (rows.get(key) ?? null)) {
          return { written: false, refusal: 'unavailable' }
        }
        if (value === null) {
          rows.delete(key)
          if (loseDeleteReply) {
            return { written: false, refusal: 'unavailable' }
          }
        } else {
          rows.set(key, value)
        }
      }
      return { written: true }
    }
  }
  publishPageDeviceStore(store)
  const source = { client: createFakeRpcClient(), clientKey: 1, sessionId: 'chat', draftKey: null }
  return mobileMcpAppOutcome(source, 'item', 'view')
}

afterEach(() => publishPageDeviceStore(null))

it('blocks a repeat after process loss before the first reply, even with another RPC client', async () => {
  const rows = new Map<string, string>()
  const before = mount(rows)
  expect(await before.begin()).toBe('started')
  const reopened = mount(rows)
  expect(await reopened.begin()).toBe('unknown')
  const token = reopened.snapshot()
  if (!token) {
    throw new Error('Missing warning')
  }
  await reopened.acknowledge(token)
  expect(await reopened.begin()).toBe('started')
  await before.finish(false)
  expect(await mount(rows).begin()).toBe('unknown')
  await reopened.finish(false)
  expect(rows.size).toBe(0)
})

it('blocks overlapping calls and keeps a newer page warning across stale acknowledgements', async () => {
  const rows = new Map<string, string>()
  expect(await mount(rows, false).begin()).toBe('unavailable')
  const view = mount(rows)
  expect(await view.begin()).toBe('started')
  expect(await view.begin()).toBe('busy')
  await view.finish(true)
  const earlier = view.snapshot()
  if (!earlier) {
    throw new Error('Missing initial warning')
  }
  const other = mount(rows)
  expect(await other.begin()).toBe('unknown')
  const warning = other.snapshot()
  if (!warning) {
    throw new Error('Missing shared warning')
  }
  await other.acknowledge(warning)
  expect(await other.begin()).toBe('started')
  await other.finish(true)
  await view.acknowledge(earlier)
  expect(rows.size).toBe(1)
  const current = view.snapshot()
  if (!current) {
    throw new Error('A stale acknowledgement allowed a duplicate call')
  }
  await view.acknowledge(current)
  expect(view.snapshot()).toBeUndefined()
  expect(rows.size).toBe(0)
})

it('admits only one of two pages that read the same empty row', async () => {
  const rows = new Map<string, string>()
  const left = mount(rows)
  const right = mount(rows)
  expect((await Promise.all([left.begin(), right.begin()])).sort()).toEqual(['started', 'unknown'])
})

it('allows the same page to continue when another page already acknowledged a known result', async () => {
  const rows = new Map<string, string>()
  const sending = mount(rows)
  expect(await sending.begin()).toBe('started')
  const other = mount(rows)
  expect(await other.begin()).toBe('unknown')
  const warning = other.snapshot()
  if (!warning) {
    throw new Error('Missing warning')
  }
  await other.acknowledge(warning)
  await sending.finish(false)
  expect(sending.snapshot()).toBeUndefined()
  expect(await sending.begin()).toBe('started')
})

it('keeps a lost reply blocked when another page cleared the marker', async () => {
  const rows = new Map<string, string>()
  const sender = mount(rows)
  const other = mount(rows)
  expect(await sender.begin()).toBe('started')
  expect(await other.begin()).toBe('unknown')
  const previous = other.snapshot()
  if (!previous) {
    throw new Error('Missing shared warning')
  }
  await other.acknowledge(previous)
  expect(rows.size).toBe(0)
  await sender.finish(true)
  const warning = sender.snapshot()
  if (!warning) {
    throw new Error('Missing lost reply warning')
  }
  expect(await other.begin()).toBe('unknown')
  rows.clear()
  expect(await sender.begin()).toBe('unknown')
  expect(sender.snapshot()).toBe(warning)
  await sender.acknowledge(warning)
  expect(await sender.begin()).toBe('started')
})

it('reconciles a lost deletion reply against the durable row before warning', async () => {
  const view = mount(new Map(), true, true)
  expect(await view.begin()).toBe('started')
  await view.finish(false)
  expect(view.snapshot()).toBeUndefined()
  expect(await view.begin()).toBe('started')
})
