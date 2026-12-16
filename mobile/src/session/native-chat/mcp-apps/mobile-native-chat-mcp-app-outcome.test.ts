import { afterEach, expect, it } from 'vitest'
import type { DeviceStore } from '../../../device-store/device-store-contract'
import {
  createDeviceStorePage,
  serveDeviceStoreVerb
} from '../../../mobile-web-shell/native-capabilities/device-store-verb-server'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import {
  publishPageDeviceStore,
  type PageDeviceStore
} from '../../../mobile-web-shell/bridge/page-storage/page-device-store'
import { mobileMcpAppOutcome } from './mobile-native-chat-mcp-app-outcome'

const devices = new WeakMap<Map<string, string>, Pick<DeviceStore, 'read' | 'write'>>()

function mount(
  rows: Map<string, string>,
  writable = true,
  loseDeleteReply = false,
  loseHoldAndCleanup = false
) {
  const page = createDeviceStorePage()
  const store: PageDeviceStore = {
    available: () => true,
    read: (table, keys) => device.read('host', table, keys),
    write: async (table, ops) => {
      if (loseHoldAndCleanup && ops[0]?.claim === 'settle') {
        loseHoldAndCleanup = false
        throw new Error('Cleanup never reached the shell')
      }
      if (!writable) {
        return { written: false, refusal: 'unavailable' }
      }
      const result = await serveDeviceStoreVerb(
        device,
        'host',
        { action: 'write', table, ops },
        page
      )
      if (loseHoldAndCleanup && ops[0]?.claim === 'hold') {
        throw new Error('Lost reservation response')
      }
      if (!('written' in result) || (loseDeleteReply && ops[0]?.value === null)) {
        return { written: false, refusal: 'unavailable' }
      }
      return result
    }
  }
  const device: Pick<DeviceStore, 'read' | 'write'> = devices.get(rows) ?? {
    read: async (_host, _table, keys) => ({
      status: 'ok',
      values: keys.map((key) => rows.get(key) ?? null)
    }),
    write: async (_host, _table, ops) => {
      for (const { key, value, expectedValue } of ops) {
        if (expectedValue !== (rows.get(key) ?? null)) {
          return { written: false, refusal: 'unavailable' }
        }
        if (value === null) {
          rows.delete(key)
        } else {
          rows.set(key, value)
        }
      }
      return { written: true }
    }
  }
  devices.set(rows, device)
  publishPageDeviceStore(store)
  const source = { client: createFakeRpcClient(), clientKey: 1, sessionId: 'chat', draftKey: null }
  return { ...mobileMcpAppOutcome(source, 'item', 'view'), close: page.close }
}

afterEach(() => publishPageDeviceStore(null))

it('blocks a repeat after process loss before the first reply, even with another RPC client', async () => {
  const rows = new Map<string, string>()
  const before = mount(rows)
  expect(await before.begin()).toBe('started')
  before.close()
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
  await view.finish(true, 'older-receipt')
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
  expect(await view.acknowledge(earlier)).toBeUndefined()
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

it('blocks another page from acknowledging until the sender receives its reply', async () => {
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
  expect(rows.size).toBe(1)
  expect(await other.begin()).toBe('unknown')
  await sending.finish(false)
  expect(rows.size).toBe(0)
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
  rows.clear()
  await sender.finish(true)
  await other.acknowledge(previous)
  expect(rows.size).toBe(1)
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

it('recovers an abandoned hold on the same page when both setup and cleanup replies are missing', async () => {
  const rows = new Map<string, string>()
  const view = mount(rows, true, false, true)
  expect(await view.begin()).toBe('unknown')
  const warning = view.snapshot()
  if (!warning) {
    throw new Error('Missing abandoned hold')
  }
  await view.acknowledge(warning)
  expect(await view.begin()).toBe('started')
  await view.finish(false)
  expect(rows.size).toBe(0)
})

it('settles the original call after a subscriber observes a missing marker', async () => {
  const rows = new Map<string, string>()
  const view = mount(rows)
  expect(await view.begin()).toBe('started')
  rows.clear()
  const unsubscribe = view.subscribe(() => {})
  await view.finish(true, 'current-receipt')
  unsubscribe()
  expect(await view.begin()).toBe('unknown')
  expect(rows.size).toBe(1)
  const warning = view.snapshot()
  if (!warning) {
    throw new Error('Missing outcome warning')
  }
  expect(await view.acknowledge(warning)).toBe('current-receipt')
  expect(await view.begin()).toBe('started')
})
