import { expect, it, vi } from 'vitest'
import type { SharedClientEventListener } from '../../../transport/connection/shared-client-events'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  mobileNativeChatHostPreference,
  type MobileNativeChatHostPreferenceKind
} from './mobile-native-chat-host-preference'

const stream = vi.hoisted(() => ({ emit: (_event: unknown): void => {} }))
vi.mock('../../../transport/connection/shared-client-events', () => ({
  subscribeSharedClientEvents: (_client: unknown, listener: SharedClientEventListener) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests emit only the event shapes the listener reads
    stream.emit = listener as (event: unknown) => void
    return () => {}
  }
}))
vi.mock('../../../query/host-read-client', () => ({ hostReadClient: (client: unknown) => client }))
vi.mock('../../../query/host-settings-query', () => ({ invalidateHostSettingsCache: () => {} }))
vi.mock('./mobile-native-chat-host-preference-operations', () => ({
  botQueueFollowUpsRead: {},
  nativeChatQueueFollowUpsRead: {},
  nativeChatCiResultLinesRead: {}
}))

let generation = 0
let reconnect = (): void => {}

function setup() {
  const reads: ((value: boolean) => void)[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the preference calls only request, interpret, changed and snapshotKey
  const kind = {
    read: {
      request: () => new Promise<boolean>((resolve) => reads.push(resolve)),
      interpret: (value: boolean) => ({ accepted: true, value })
    },
    changed: (event: { type: string; value?: boolean }) =>
      event.type === 'changed' ? event.value : undefined,
    snapshotKey: 'nativeChatQueueFollowUps',
    unreported: true
  } as unknown as MobileNativeChatHostPreferenceKind
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the preference calls only these three client methods
  const client = {
    getState: () => 'connected',
    getGeneration: () => generation,
    onStateChange: (listener: () => void) => {
      reconnect = listener
      return () => {}
    }
  } as unknown as RpcClient
  const preference = mobileNativeChatHostPreference(client, kind)
  const reports = vi.fn()
  preference.subscribe(() => {})
  preference.onReport(reports)
  return { preference, reads, reports }
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

it('ranks a reread from when it is sent and a write reply from when it arrives', async () => {
  const { preference, reads } = setup()
  const write = preference.beginAnswer('write')
  reads[0](false)
  await flush()
  expect(write(true)).toBe(true)
  expect(preference.getReportedSnapshot()).toBe(true)

  // The host sent this report before it built the write's reply.
  const overtaken = preference.beginAnswer('write')
  stream.emit({ type: 'changed', value: false })
  expect(overtaken(true)).toBe(true)
  expect(preference.getReportedSnapshot()).toBe(true)

  // Two Retry presses: the later reread still lands after the earlier one.
  const first = preference.beginAnswer('read')
  const second = preference.beginAnswer('read')
  expect(first(false)).toBe(true)
  expect(second(true)).toBe(true)
  expect(preference.getReportedSnapshot()).toBe(true)

  // A report that arrived after a reread was sent outranks it, but an event doesn't verify it.
  const stale = preference.beginAnswer('read')
  stream.emit({ type: 'changed', value: false })
  expect(stale(true)).toBe(false)
  expect(preference.getReportedSnapshot()).toBe(false)

  // A reply from before a transport cutover is not shown until the successor reports.
  const cutOver = preference.beginAnswer('write')
  generation += 1
  expect(cutOver(true)).toBe(false)
  expect(preference.getReportedSnapshot()).toBe(false)
})

it("verifies a write reply from before a reconnect by its successor's read", async () => {
  const { preference, reads } = setup()
  const write = preference.beginAnswer('write')
  generation += 1
  reconnect()
  reads[1](true)
  await flush()
  expect(write(false)).toBe(true)
  expect(preference.getReportedSnapshot()).toBe(true)
})

it('tells report listeners about a report that matches the stored value', async () => {
  const { reads, reports } = setup()
  reads[0](true)
  await flush()
  stream.emit({ type: 'changed', value: true })
  expect(reports).toHaveBeenCalledTimes(2)
})

it('settles a write only with a read sent after it on the current connection, never an event', async () => {
  const { preference, reads } = setup()
  const answeredAfterWrite = preference.answeredSince()
  // The host may have sampled this before it applied the write.
  stream.emit({ type: 'changed', value: true })
  expect(answeredAfterWrite()).toBe(false)
  expect(preference.beginAnswer('read')(true)).toBe(true)
  expect(answeredAfterWrite()).toBe(true)
  generation += 1
  reconnect()
  expect(answeredAfterWrite()).toBe(false)
  reads[1](false)
  await flush()
  expect(answeredAfterWrite()).toBe(true)
})

it('does not settle a write with a read sent before it, even one landing after the reread failed', async () => {
  const { preference, reads } = setup()
  const answeredAfterWrite = preference.answeredSince()
  reads[0](true)
  await flush()
  expect(preference.getReportedSnapshot()).toBe(true)
  expect(answeredAfterWrite()).toBe(false)
})

it('holds a reconnect read until the last write in flight replies, so the host has applied it', () => {
  const { preference, reads } = setup()
  const endFirst = preference.beginWrite()
  const endSecond = preference.beginWrite()
  reconnect()
  expect(reads).toHaveLength(1)
  endFirst()
  expect(reads).toHaveLength(1)
  endSecond()
  expect(reads).toHaveLength(2)
})
