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

  it('reports an active client only after an admitted non-version command on an open socket', async () => {
    expect(proxy.hasActiveClient()).toBe(false)

    const client = await connect(endpoint)
    expect(proxy.hasActiveClient()).toBe(false)

    await sendAndReceive(client, { id: 1, method: 'Browser.getVersion' })
    expect(proxy.hasActiveClient()).toBe(false)

    const refused = await sendAndReceive(client, { id: 2, method: 'Network.clearBrowserCookies' })
    expect(refused).toHaveProperty('error')
    expect(proxy.hasActiveClient()).toBe(false)

    await sendAndReceive(client, { id: 3, method: 'Target.getTargets' })
    expect(proxy.hasActiveClient()).toBe(true)

    const closed = new Promise<void>((resolve) => client.once('close', () => resolve()))
    client.close()
    await closed
    expect(proxy.hasActiveClient()).toBe(false)

    const replacement = await connect(endpoint)
    expect(proxy.hasActiveClient()).toBe(false)
    await sendAndReceive(replacement, { id: 4, method: 'Target.getTargets' })
    expect(proxy.hasActiveClient()).toBe(true)

    await proxy.stop()
    expect(proxy.hasActiveClient()).toBe(false)
    replacement.close()
  })

  // Issue 75736: escaping a huge logged string to JSON aborts the main process.
  it('forwards a huge console or exception text cut short, in the same protocol shape', async () => {
    const client = await connect(endpoint)
    await sendAndReceive(client, { id: 1, method: 'Target.getTargets' })
    const huge = '\n'.repeat(3_000_000)

    const cut = `${'\n'.repeat(174_762)}\u2026`

    const logged = nextMessage(client)
    mock.emit('message', {}, 'Runtime.consoleAPICalled', {
      type: 'log',
      args: [
        { type: 'string', value: 'short' },
        { type: 'string', value: huge },
        {
          type: 'object',
          subtype: 'error',
          objectId: '1.2.3',
          description: huge,
          preview: { type: 'object', subtype: 'error', description: huge, properties: [] }
        },
        {
          type: 'object',
          subtype: 'map',
          objectId: '1.2.4',
          preview: {
            type: 'object',
            subtype: 'map',
            properties: [{ name: huge, type: 'number', value: '1' }],
            entries: [
              {
                key: { type: 'string', description: huge },
                value: { type: 'string', description: huge }
              }
            ]
          }
        }
      ]
    })
    expect(await logged).toMatchObject({
      method: 'Runtime.consoleAPICalled',
      params: {
        type: 'log',
        args: [
          { type: 'string', value: 'short' },
          { type: 'string', value: cut },
          {
            type: 'object',
            subtype: 'error',
            objectId: '1.2.3',
            description: cut,
            preview: { type: 'object', subtype: 'error', description: cut, properties: [] }
          },
          {
            type: 'object',
            subtype: 'map',
            objectId: '1.2.4',
            preview: {
              type: 'object',
              subtype: 'map',
              properties: [{ name: cut, type: 'number', value: '1' }],
              entries: [
                {
                  key: { type: 'string', description: cut },
                  value: { type: 'string', description: cut }
                }
              ]
            }
          }
        ]
      }
    })

    const thrown = nextMessage(client)
    mock.emit('message', {}, 'Runtime.exceptionThrown', {
      exceptionDetails: {
        text: 'Uncaught',
        exception: { type: 'object', subtype: 'error', preview: { description: huge } }
      }
    })
    expect(await thrown).toMatchObject({
      params: {
        exceptionDetails: {
          text: 'Uncaught',
          exception: {
            type: 'object',
            subtype: 'error',
            preview: { description: `${'\n'.repeat(1_048_576)}\u2026` }
          }
        }
      }
    })
    client.close()
  })

  // agent-browser would take the thrown error for the element and answer about that.
  it.each([
    {
      problem: 'selector the page cannot parse',
      invalid: `SyntaxError: Failed to execute 'querySelector' on 'Document': 'text=Save' is not a valid selector.`
    },
    {
      problem: 'XPath prefix the page cannot resolve',
      invalid: `NamespaceError: Failed to execute 'evaluate' on 'Document': The string '//svg:text' contains unresolvable namespaces.`
    }
  ])('fails a lookup whose $problem, and forwards other page errors', async ({ invalid }) => {
    const client = await connect(endpoint)
    const thrown = (className: string, description: string) => ({
      result: { type: 'object', subtype: 'error', className, objectId: '1.2.3' },
      exceptionDetails: { exception: { className, description } }
    })
    const lookup = (id: number) =>
      sendAndReceive(client, { id, method: 'Runtime.evaluate', params: { expression: 'x' } })

    mock.webContents.debugger.sendCommand.mockResolvedValue(
      thrown('DOMException', `${invalid}\n    at <anonymous>:1:10`)
    )
    expect(await lookup(1)).toMatchObject({ id: 1, error: { message: invalid } })

    const other = thrown('TypeError', 'TypeError: x is not a function')
    mock.webContents.debugger.sendCommand.mockResolvedValue(other)
    expect(await lookup(2)).toMatchObject({ id: 2, result: other })
    client.close()
  })
})
