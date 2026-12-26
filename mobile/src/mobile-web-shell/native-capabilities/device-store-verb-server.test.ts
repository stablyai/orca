import { expect, it } from 'vitest'
import type { DeviceStore } from '../../device-store/device-store-contract'
import {
  mobileNativeChatAnnotationsDeviceKey,
  chatRecoveryDeviceKey
} from '../../drafts/chat-annotation-key'
import { serveDeviceStoreVerb } from './device-store-verb-server'

it('refuses a whole batch containing another workspace’s annotation row, including a hashed key', async () => {
  const rows = new Map<string, string>()
  const store: Pick<DeviceStore, 'read' | 'write'> = {
    read: async (_, __, keys) => ({
      status: 'ok',
      values: keys.map((key) => rows.get(key) ?? null)
    }),
    write: async (_, __, ops) => {
      for (const { key, value } of ops) {
        if (value === null) {
          rows.delete(key)
        } else {
          rows.set(key, value)
        }
      }
      return { written: true }
    }
  }
  const route = '/h/host/session/repo%2Fa'
  const own = mobileNativeChatAnnotationsDeviceKey('host', 'repo/a')
  const other = mobileNativeChatAnnotationsDeviceKey('host', 'b'.repeat(512))
  rows.set(other, 'private')
  const read = (path: string, keys: string[], hostArea = false) =>
    serveDeviceStoreVerb(
      store,
      { hostId: 'host', pathname: path, ownsHostArea: hostArea },
      { action: 'read', table: 'draft', keys }
    )
  const write = (keys: string[]) =>
    serveDeviceStoreVerb(
      store,
      { hostId: 'host', pathname: route, ownsHostArea: false },
      { action: 'write', table: 'draft', ops: keys.map((key) => ({ key, value: 'new' })) }
    )
  for (const part of ['drafts', 'annotations'] as const) {
    const recovery = chatRecoveryDeviceKey('host', 'b'.repeat(512), part)
    expect(await read(route, [own, recovery])).toEqual({ refusal: 'unavailable' })
    expect(await write([own, recovery])).toEqual({ written: false, refusal: 'unavailable' })
  }
  expect(await read(route, [own, other])).toEqual({ refusal: 'unavailable' })
  expect(await read('/h/host/group/one', [own])).toEqual({ refusal: 'unavailable' })
  expect(await write([own, other])).toEqual({ written: false, refusal: 'unavailable' })
  expect([...rows]).toEqual([[other, 'private']])
  expect(await write([own])).toEqual({ written: true })
  expect(await read(route, [own])).toEqual({ values: ['new'], deferred: [] })
  expect(await read('/h/host', [own, other], true)).toEqual({
    values: ['new', 'private'],
    deferred: []
  })
})
