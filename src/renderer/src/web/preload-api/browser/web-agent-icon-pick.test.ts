import { describe, expect, it } from 'vitest'
import { agentIconFromFile } from './web-agent-icon-pick'

const file = (name: string, bytes: Uint8Array) => ({
  name,
  size: bytes.byteLength,
  arrayBuffer: async () => bytes.slice().buffer
})

describe('agentIconFromFile', () => {
  it('keeps an icon under the desktop picker rules', async () => {
    expect(await agentIconFromFile(file('logo.PNG', new Uint8Array([1, 2, 3])))).toEqual({
      dataUrl: 'data:image/png;base64,AQID',
      fileName: 'logo.PNG'
    })
    expect(await agentIconFromFile(file('logo.gif', new Uint8Array([1])))).toMatchObject({
      errorCode: 'unsupported'
    })
    const big = new Uint8Array(256 * 1024 + 1)
    expect(await agentIconFromFile(file('big.webp', big))).toMatchObject({ errorCode: 'tooLarge' })
  })
})
