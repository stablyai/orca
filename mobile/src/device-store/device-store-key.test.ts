import { expect, it } from 'vitest'
import { loadDeviceStoreKey } from './device-store-key'

it('preserves drafts if a second process opens storage before the owner publishes its key', async () => {
  const drafts = new Set(['unsent'])
  let stored: string | null = null
  const observer = {
    keychain: { read: async () => stored },
    hasStoredValues: async () => drafts.size > 0,
    wipeAllValues: async () => drafts.clear()
  }
  expect(await loadDeviceStoreKey(observer)).toBeNull()
  expect(drafts.has('unsent')).toBe(true)
  stored = 'ab'.repeat(32)
  const loaded = await loadDeviceStoreKey(observer)
  expect(await loaded?.encoded('hex')).toBe(stored)
})
