import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'

import { CdpWsProxy } from './cdp-ws-proxy'
import {
  connect,
  createMockWebContents,
  nextMessage,
  sendAndReceive,
  mockAsWebContents,
  type MockWebContents
} from './cdp-ws-proxy-test-harness'

vi.mock('electron', () => ({
  webContents: { fromId: vi.fn() }
}))

describe('CdpWsProxy', () => {
  let mock: MockWebContents
  let proxy: CdpWsProxy
  let endpoint: string
  let releasePaint: Mock<() => void>
  let holdPaint: Mock<() => () => void>

  beforeEach(async () => {
    mock = createMockWebContents()
    releasePaint = vi.fn()
    holdPaint = vi.fn(() => releasePaint)
    proxy = new CdpWsProxy(mockAsWebContents(mock), holdPaint)
    endpoint = await proxy.start()
  })

  afterEach(async () => {
    await proxy.stop()
  })

  it('publishes safe discovery for a retained private document', async () => {
    mock.webContents.getURL.mockReturnValue('https://kagi.com/search?token=discovery-secret&q=one')
    mock.webContents.getTitle.mockReturnValue(
      'https://kagi.com/search?token=discovery-secret&q=one'
    )
    const client = await connect(endpoint)
    const response = await sendAndReceive(client, { id: 1, method: 'Target.getTargets' })
    expect(response).toMatchObject({
      result: {
        targetInfos: [
          {
            url: 'https://kagi.com/search?q=one',
            title: 'https://kagi.com/search?q=one'
          }
        ]
      }
    })
    expect(JSON.stringify(response)).not.toContain('discovery-secret')
    client.close()
  })

  it('keeps running when a debugger event is too large to serialize', async () => {
    const client = await connect(endpoint)
    const oversized = {
      toJSON(): never {
        throw new RangeError('Invalid string length')
      }
    }
    expect(() => {
      mock.emit('message', {}, 'Network.requestWillBeSent', oversized)
    }).not.toThrow()
    const forwarded = nextMessage(client)
    mock.emit('message', {}, 'Page.frameNavigated', { url: 'https://example.com/still-up' })
    await expect(forwarded).resolves.toMatchObject({
      method: 'Page.frameNavigated',
      params: { url: 'https://example.com/still-up' }
    })
    client.close()
  })
})
