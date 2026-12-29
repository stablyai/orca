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

it('tells a mounted page of an imported terminal font and of its removal', async () => {
  const font = 'orca:terminalFont'
  const imported = JSON.stringify({ name: 'D2Coding', fileName: 'font-1.ttf' })
  const native: Record<string, string> = {}
  const pair = createFakeBridgePortPair({ storage: native })
  try {
    await pair.flush()
    expect(pair.client.getShellSession()?.storage).toEqual({})

    native[font] = imported
    pair.host.publishStorage()
    await pair.flush()
    expect(pair.client.getShellSession()?.storage).toEqual({ [font]: imported })

    native[font] = JSON.stringify({ name: 'Icons', fileName: 'font-2.woff2' })
    pair.host.publishStorage()
    await pair.flush()
    expect(pair.client.getShellSession()?.storage).toEqual({ [font]: native[font] })

    delete native[font]
    pair.host.publishStorage()
    await pair.flush()
    expect(pair.client.getShellSession()?.storage).toEqual({})
  } finally {
    await disposeBridgePortPair(pair)
  }
})
