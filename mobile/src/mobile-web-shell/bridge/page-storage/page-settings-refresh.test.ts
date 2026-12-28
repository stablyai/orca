import { expect, it } from 'vitest'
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
