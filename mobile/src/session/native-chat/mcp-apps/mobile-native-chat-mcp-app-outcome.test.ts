import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import {
  canReserveOutcome,
  seedRootIndex,
  createRootIndex,
  recordIndexedFile,
  wouldExceedCap
} from '../../../device-store/device-store-eviction'
import { encodeDeviceStoreValue } from '../../../device-store/device-store-value-codec'
import { deviceStoreRows } from '../../../device-store/device-store-files'
import { createFakeGenerationFileSystem } from '../../../mobile-web-shell/generations/generation-file-system-fake'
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
  loseHoldAndCleanup = false,
  blockedDeletes = 0,
  failSettlement?: 'before' | 'after'
) {
  const page = createDeviceStorePage()
  const store: PageDeviceStore = {
    available: () => true,
    read: (table, keys) => device.read('host', table, keys),
    write: async (table, ops) => {
      if (failSettlement === 'before' && ops[0]?.claim === 'settle') {
        failSettlement = undefined
        throw new Error('Settlement never reached the shell')
      }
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
        if (failSettlement === 'after' && value !== null && expectedValue) {
          failSettlement = undefined
          return { written: false, refusal: 'unavailable' }
        }
        if (value === null && blockedDeletes > 0) {
          blockedDeletes--
          return { written: false, refusal: 'unavailable' }
        }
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

it('reserves retained drafts only for single tool attempts and conditional recovery', async () => {
  const rows = new Map<string, string>()
  const owner = mount(rows)
  const other = createDeviceStorePage()
  const key = 'draft:mcp-outcome::["chat","item","view"]'
  const write = (...ops: unknown[]) =>
    serveDeviceStoreVerb(
      devices.get(rows)!,
      'host',
      {
        action: 'write',
        table: 'draft',
        ops
      },
      other
    )
  const marker = { attemptId: '0e83ad66-7a0b-4f56-8190-446243de3897', tool: 'send' }
  const hold = { key, expectedValue: null, value: encodeDeviceStoreValue(marker), claim: 'hold' }
  const refused = { written: false, refusal: 'unavailable' }
  expect(await write({ ...hold, claim: undefined })).toEqual(refused)
  expect(
    await write({ ...hold, value: encodeDeviceStoreValue({ ...marker, draft: 'text' }) })
  ).toEqual(refused)
  expect(await write({ ...hold, key: 'draft:text' })).toEqual(refused)
  expect(await write({ ...hold, key: 'draft:text', claim: undefined }, hold)).toEqual(refused)
  expect(await owner.begin('send')).toBe('started')
  const expectedValue = rows.get(key)
  expect(expectedValue).toBeDefined()
  expect(await write({ key, expectedValue, value: null })).toEqual(refused)
  owner.close()
  expect(await write({ key, expectedValue, value: hold.value })).toEqual(refused)
  expect(await write({ key, expectedValue, value: null })).toEqual({ written: true })
  expect(rows.size).toBe(0)
})

it('bounds retained rows across paired hosts without granting a fresh quota before indexing', () => {
  const index = createRootIndex()
  expect(canReserveOutcome(index, '/a')).toBe(false)
  index.exact = true
  index.complete = true
  for (const host of ['a', 'b', 'c', 'd']) {
    expect(canReserveOutcome(index, '/' + host)).toBe(true)
    for (let i = 0; i < 256; i++) {
      recordIndexedFile(index, `/${host}/00/${i}.held`, 24, 0)
    }
    expect(canReserveOutcome(index, '/' + host)).toBe(false)
  }
  expect(canReserveOutcome(index, '/other')).toBe(false)
  expect(wouldExceedCap(index, 16 * 1024 * 1024, [{ uri: '/other/00/draft', size: 2048 }])).toBe(
    false
  )
})

it('isolates reused legacy rows and keeps older unscoped warnings local', async () => {
  const rows = new Map<string, string>()
  const page = mount(rows)
  const legacy = (legacyRow?: string) =>
    mobileMcpAppOutcome(
      { client: createFakeRpcClient(), clientKey: 1, sessionId: 'chat', draftKey: null, legacyRow },
      'item',
      undefined
    )
  const receipt = 'ebfd0c82-5333-437d-b874-85baac519b43'
  const old = legacy()
  expect(await old.begin('send')).toBe('started')
  await old.finish({ tool: 'send', receipt })
  page.close()
  const next = mount(rows)
  const first = legacy('[1,1]')
  expect(await first.begin()).toBe('unknown')
  const warning = first.snapshot()!
  expect(warning).toEqual({ tool: 'send' })
  expect(await first.recover(warning, async () => null, true)).toBe(true)
  await first.acknowledge(warning, async () => {
    throw new Error('Cannot acknowledge a receipt without a generation')
  })
  expect(rows.size).toBe(0)
  expect(await first.begin('send')).toBe('started')
  await first.finish({ tool: 'send', receipt })
  next.close()
  const reopened = mount(rows)
  const replacement = legacy('[2,1]')
  expect(await replacement.begin('list')).toBe('started')
  await replacement.finish()
  expect(await legacy('[1,1]').begin()).toBe('unknown')
  expect(legacy('[1,1]').snapshot()).toEqual({ tool: 'send', receipt })
  reopened.close()
})

it('expires ordinary drafts while preserving unchecked results through launch maintenance', async () => {
  const fs = createFakeGenerationFileSystem()
  const rootUri = fs.rootUri + '/drafts'
  const rows = new Map<string, string>()
  const view = mount(rows)
  expect(await view.begin('send')).toBe('started')
  view.close()
  const [held, draft] = deviceStoreRows({ cache: fs.rootUri, draft: rootUri }, 'host', 'draft', [
    ...rows.keys(),
    'draft:ordinary'
  ])
  const modifiedAt = 1700000000000
  for (const row of [held!, draft!]) {
    fs.seed(row.uri.slice(fs.rootUri.length + 1), {
      kind: 'file',
      bytes: new Uint8Array([1]),
      modifiedAt
    })
  }
  vi.stubGlobal('requestIdleCallback', (run: () => void) => queueMicrotask(run))
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const index = createRootIndex()
  await seedRootIndex({
    fs,
    rootUri,
    index,
    table: 'draft',
    now: modifiedAt + 31 * 86400000,
    exact: true,
    loadPairedHostIds: async () => ['host'],
    runSlice: async (run) => {
      await run()
      return true
    }
  })
  expect(await fs.fileExists(draft!.uri)).toBe(false)
  expect(await fs.fileExists(held!.uri)).toBe(true)
  expect(index.entries.has(held!.uri)).toBe(true)
})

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
  await reopened.acknowledge(token, async () => true)
  expect(await reopened.begin()).toBe('started')
  await before.finish()
  expect(await mount(rows).begin()).toBe('unknown')
  await reopened.finish()
  expect(rows.size).toBe(0)
})

it('blocks overlapping calls and keeps a newer page warning across stale acknowledgements', async () => {
  const rows = new Map<string, string>()
  expect(await mount(rows, false).begin()).toBe('unavailable')
  const view = mount(rows)
  expect(await view.begin()).toBe('started')
  expect(await view.begin()).toBe('busy')
  expect(view.busy()).toBe(true)
  await view.finish({ receipt: '0e83ad66-7a0b-4f56-8190-446243de3897' })
  expect(view.busy()).toBe(false)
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
  await other.acknowledge(warning, async () => true)
  expect(await other.begin()).toBe('started')
  await other.finish({})
  await view.acknowledge(earlier, async () => {
    throw new Error('Stale receipt')
  })
  expect(rows.size).toBe(1)
  const current = view.snapshot()
  if (!current) {
    throw new Error('A stale acknowledgement allowed a duplicate call')
  }
  await view.acknowledge(current, async () => true)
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
  await other.recover(warning, async () => ({
    tool: 'send',
    receipt: 'ebfd0c82-5333-437d-b874-85baac519b43'
  }))
  expect(other.snapshot()).toBe(warning)
  await other.acknowledge(warning, async () => true)
  expect(rows.size).toBe(1)
  expect(await other.begin()).toBe('unknown')
  await sending.finish()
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
  await sender.finish({})
  await other.acknowledge(previous, async () => true)
  expect(rows.size).toBe(1)
  const warning = sender.snapshot()
  if (!warning) {
    throw new Error('Missing lost reply warning')
  }
  expect(await other.begin()).toBe('unknown')
  rows.clear()
  expect(await sender.begin()).toBe('unknown')
  expect(sender.snapshot()).toBe(warning)
  await sender.acknowledge(warning, async () => true)
  expect(await sender.begin()).toBe('started')
})

it('can verify a recovered receipt after another page cleared the lost reply marker', async () => {
  const rows = new Map<string, string>()
  const sender = mount(rows)
  expect(await sender.begin('send')).toBe('started')
  await sender.finish({})
  rows.clear()
  const receipt = '2d879ed4-d2d3-4451-bc5a-0f41ca5f9ddd'
  await sender.recover(sender.snapshot()!, async () => ({ receipt }), true)
  expect(sender.snapshot()).toEqual({ receipt })
  await sender.acknowledge(sender.snapshot()!, async (id) => id === receipt)
  expect(await sender.begin('send')).toBe('started')
})

it('reconciles a lost deletion reply against the durable row before warning', async () => {
  const view = mount(new Map(), true, true)
  expect(await view.begin()).toBe('started')
  await view.finish()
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
  await view.acknowledge(warning, async () => true)
  expect(await view.begin()).toBe('started')
  await view.finish()
  expect(rows.size).toBe(0)
})

it('settles the original call after a subscriber observes a missing marker', async () => {
  const rows = new Map<string, string>()
  const view = mount(rows)
  expect(await view.begin()).toBe('started')
  rows.clear()
  const unsubscribe = view.subscribe(() => {})
  await view.finish({ receipt: '0e83ad66-7a0b-4f56-8190-446243de3897' })
  unsubscribe()
  expect(await view.begin()).toBe('unknown')
  expect(rows.size).toBe(1)
  const warning = view.snapshot()
  if (!warning) {
    throw new Error('Missing outcome warning')
  }
  await view.acknowledge(
    warning,
    async (receipt) => receipt === '0e83ad66-7a0b-4f56-8190-446243de3897'
  )
  expect(await view.begin()).toBe('started')
})

it('recovers the actual host receipt when the attempted tool never settled on the page', async () => {
  const rows = new Map<string, string>()
  const sender = mount(rows)
  expect(await sender.begin('next')).toBe('started')
  sender.close()
  const reopened = mount(rows)
  expect(await reopened.begin()).toBe('unknown')
  const token = reopened.snapshot()
  if (!token) {
    throw new Error('Missing pending outcome')
  }
  expect(token.tool).toBe('next')
  const notice = {
    tool: 'next',
    attemptId: sender.attemptId(),
    receipt: 'ebfd0c82-5333-437d-b874-85baac519b43'
  }
  expect(await reopened.recover(token, async () => undefined)).toBe(false)
  expect(reopened.snapshot()).toBe(token)
  const later = { ...notice, attemptId: '2d879ed4-d2d3-4451-bc5a-0f41ca5f9ddd' }
  expect(await reopened.recover(token, async () => later)).toBe(false)
  expect(reopened.snapshot()).toBe(token)
  expect(await reopened.recover(token, async () => notice)).toBe(false)
  await reopened.acknowledge(token, async () => true)
  reopened.close()
  const reader = mount(rows)
  expect(await reader.begin()).toBe('unknown')
  const restored = reader.snapshot()
  expect(restored).toEqual(notice)
  if (!restored) {
    throw new Error('Missing recovered outcome')
  }
  await reader.acknowledge(restored, async (receipt) => receipt === notice.receipt)
  expect(rows.size).toBe(0)
})

it('keeps long tool names and their receipts clearable across a page restart', async () => {
  const rows = new Map<string, string>()
  const sender = mount(rows)
  const receipt = 'ebfd0c82-5333-437d-b874-85baac519b43'
  const tool = Array.from({ length: 512 }, (_, i) => String.fromCharCode(0x410 + i)).join('')
  expect(await sender.begin('next')).toBe('started')
  const sealedBytes = () => Math.ceil((Array.from(rows.values())[0]!.length * 3) / 4) + 28
  const held = sealedBytes()
  await sender.finish({ tool, receipt, delivered: true })
  const index = createRootIndex()
  index.exact = true
  recordIndexedFile(index, 'warning', held, 0)
  const change = [{ uri: 'warning', size: sealedBytes() }]
  expect(wouldExceedCap(index, 4096, change, held)).toBe(false)
  recordIndexedFile(index, 'other', 123, 0)
  expect(wouldExceedCap(index, 4096, change, held)).toBe(false)
  expect(wouldExceedCap(index, 4096, [{ uri: 'warning', size: 4097 }], held)).toBe(true)
  sender.close()
  const reopened = mount(rows)
  expect(await reopened.begin('next')).toBe('unknown')
  const notice = reopened.snapshot()
  if (!notice) {
    throw new Error('Missing long tool warning')
  }
  expect(notice).toEqual({ tool, receipt, delivered: true })
  await reopened.acknowledge(notice, async (token) => token === receipt)
  expect(rows.size).toBe(0)
  expect(await reopened.begin('next')).toBe('started')
  await reopened.finish()
})

it('queues a follow-up behind delivery and blocks it if the receipt is lost', async () => {
  const rows = new Map<string, string>()
  const sender = mount(rows)
  const warning = { tool: 'send', receipt: 'ebfd0c82-5333-437d-b874-85baac519b43', delivered: true }
  expect(await sender.begin('send')).toBe('started')
  for (const received of [true, false]) {
    const ack = Promise.withResolvers<boolean>()
    const finished = sender.finish(warning, () => ack.promise)
    const next = sender.begin('send')
    ack.resolve(received)
    await finished
    expect(await next).toBe(received ? 'started' : 'unknown')
  }
  sender.close()
  const reopened = mount(rows)
  expect(await reopened.begin('send')).toBe('unknown')
  expect(reopened.snapshot()).toEqual(warning)
})

it.each(['before', 'after'] as const)(
  'retains the receipt when settlement fails %s releasing the claim',
  async (failure) => {
    const rows = new Map<string, string>()
    const view = mount(rows, true, false, false, 0, failure)
    expect(await view.begin('send')).toBe('started')
    const notice = {
      tool: 'send',
      delivered: true,
      receipt: '78a41aa2-a414-4d17-8663-be88b50813b4'
    }
    await view.finish(notice, async () => false)
    view.close()
    const restored = mount(rows)
    expect(await restored.begin()).toBe('unknown')
    expect(restored.snapshot()).toEqual(notice)
  }
)

it('preserves the delivered action through a lost acknowledgement and a page restart', async () => {
  const rows = new Map<string, string>()
  const sender = mount(rows)
  const receipt = 'ebfd0c82-5333-437d-b874-85baac519b43'
  expect(await sender.begin('send')).toBe('started')
  await sender.finish({ tool: 'send', receipt, delivered: true })
  sender.close()
  const reopened = mount(rows)
  expect(await reopened.begin('list')).toBe('unknown')
  const notice = reopened.snapshot()
  if (!notice) {
    throw new Error('Missing receipt')
  }
  expect(notice).toEqual({ tool: 'send', receipt, delivered: true })
  await reopened.acknowledge(notice, async () => false)
  expect(reopened.snapshot()).toBe(notice)
  expect(await mount(rows).begin('list')).toBe('unknown')
  await reopened.acknowledge(notice, async (token) => token === receipt)
  expect(await reopened.begin('list')).toBe('started')
  await reopened.finish()
})

it('requires separate checks when inspection and acknowledgement find later receipts', async () => {
  const rows = new Map<string, string>()
  const view = mount(rows)
  expect(await view.begin('send')).toBe('started')
  await view.finish({ tool: 'send' })
  const original = view.snapshot()!
  const next = { tool: 'send', receipt: 'fe49acf0-5666-49ea-a218-c6ceee420acb' }
  expect(await view.recover(original, async () => next)).toBe(false)
  expect(view.snapshot()).toBe(original)
  expect(await view.recover(original, async () => next, true)).toBe(false)
  expect(view.snapshot()).toEqual(next)
  const later = { tool: 'list', receipt: 'bfdb12e9-ab6c-4a27-8d86-38b8aa1f421b' }
  await view.acknowledge(view.snapshot()!, async () => later)
  expect(await view.begin()).toBe('unknown')
  expect(view.snapshot()).toEqual(later)
  await view.acknowledge(view.snapshot()!, async (receipt) => receipt === later.receipt)
  expect(rows.size).toBe(0)
})

it.each([true, false])(
  'retries cleanup across reloads with immediate confirmation = %s',
  async (immediate) => {
    for (const failures of [1, 2]) {
      const rows = new Map<string, string>()
      const view = mount(rows, true, false, false, failures)
      expect(await view.begin('send')).toBe('started')
      await view.finish(
        { tool: 'send', delivered: true, receipt: '78a41aa2-a414-4d17-8663-be88b50813b4' },
        async () => immediate
      )
      if (!immediate) {
        await view.acknowledge(view.snapshot()!, async () => true)
      }
      if (failures === 1) {
        expect(view.snapshot()).toBeUndefined()
      } else {
        expect(view.snapshot()).toEqual({ cleanup: true })
        view.close()
        const reader = mount(rows)
        expect(await reader.begin()).toBe('unknown')
        expect(reader.snapshot()).toEqual({ cleanup: true })
        await reader.acknowledge(reader.snapshot()!, async () => {
          throw new Error('Unexpected host request')
        })
      }
      expect(rows.size).toBe(0)
    }
  }
)
