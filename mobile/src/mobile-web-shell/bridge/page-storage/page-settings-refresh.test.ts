import { expect, it } from 'vitest'
import { BRIDGE_PROTOCOL_VERSION } from '../protocol/bridge-frame-fields'
import {
  createFakeBridgePortPair,
  disposeBridgePortPair
} from '../test-support/bridge-port-pair-test-harness'

it('keeps only unacknowledged page settings when a refresh crosses a write', async () => {
  const chat = 'orca:nativeChatText'
  const scale = 'orca:terminalTextScale'
  const native: Record<string, string> = { [chat]: '{"size":14}', [scale]: '1' }
  const pair = createFakeBridgePortPair({
    storage: native,
    onStorageWrite(key, value) {
      if (value === null) {
        delete native[key]
      } else {
        native[key] = value
      }
    }
  })
  try {
    await pair.flush()
    native[scale] = '1.25'
    pair.host.publishStorage()
    pair.client.notifyStorageWrite(chat, '{"size":22}')
    await pair.flush()
    expect(pair.client.getShellSession()?.storage).toEqual({
      [chat]: '{"size":22}',
      [scale]: '1.25'
    })

    pair.host.publishStorage()
    pair.client.notifyStorageWrite(chat, null)
    await pair.flush()
    expect(pair.client.getShellSession()?.storage).toEqual({ [scale]: '1.25' })

    native[chat] = '{"size":14}'
    pair.host.publishStorage()
    await pair.flush()
    expect(pair.client.getShellSession()?.storage).toEqual({
      [chat]: '{"size":14}',
      [scale]: '1.25'
    })
  } finally {
    await disposeBridgePortPair(pair)
  }
})

it.each(['/h/host-a', '/appearance-settings'])(
  'keeps device-wide provider preferences readable but rejects replacement and removal on %s',
  async (pathname) => {
    const key = 'orca:usagePercentageDisplayByProvider'
    const native: Record<string, string> = { [key]: '{"first":"remaining"}' }
    const pair = createFakeBridgePortPair({
      route: { pathname },
      pageRoutes: [pathname],
      storage: native,
      onStorageWrite(name, value) {
        if (value === null) {
          delete native[name]
        } else {
          native[name] = value
        }
      }
    })
    try {
      await pair.flush()
      expect(pair.client.getShellSession()?.storage[key]).toBe('{"first":"remaining"}')
      for (const value of ['{}', null]) {
        // A page can send a storage frame directly without going through the client.
        pair.host.receive(
          JSON.stringify({
            v: BRIDGE_PROTOCOL_VERSION,
            type: 'notify',
            name: 'storage',
            key,
            value
          })
        )
        await pair.flush()
        expect(native[key]).toBe('{"first":"remaining"}')
        expect(pair.client.notifyStorageWrite(key, value)).toBe(false)
      }
      native[key] = '{"second":"used"}'
      pair.host.publishStorage()
      await pair.flush()
      expect(pair.client.getShellSession()?.storage[key]).toBe('{"second":"used"}')
    } finally {
      await disposeBridgePortPair(pair)
    }
  }
)
