import { describe, expect, it } from 'vitest'
import { screenAgentCdpCommand } from './cdp-agent-storage-wipe-guard'

const inTarget = (method: string, params?: Record<string, unknown>) => [
  'Target.sendMessageToTarget',
  { sessionId: 's1', message: JSON.stringify({ id: 1, method, params }) }
]

describe('screenAgentCdpCommand', () => {
  it('refuses profile-wide cookie wipes and forwards scoped deletes and reads', () => {
    const refused: [string, Record<string, unknown>?][] = [
      ['Network.clearBrowserCookies'],
      ['Storage.clearCookies', { browserContextId: 'ctx' }],
      // Chromium drops the host filter for these origins and deletes every cookie.
      ['Storage.clearDataForOrigin', { origin: 'file:///', storageTypes: 'cookies' }],
      ['Storage.clearDataForOrigin', { origin: 'about:blank', storageTypes: 'all' }],
      [
        'Storage.clearDataForOrigin',
        { origin: 'foo://bar', storageTypes: 'local_storage, cookies' }
      ],
      ['Storage.clearDataForOrigin', { origin: 'data:,x' }],
      ['Storage.clearDataForStorageKey', { storageKey: 'file:///', storageTypes: 'cookies' }],
      inTarget('Network.clearBrowserCookies') as [string, Record<string, unknown>],
      ['Target.sendMessageToTarget', { sessionId: 's1', message: '{not json' }]
    ]
    const allowed: [string, Record<string, unknown>?][] = [
      ['Network.deleteCookies', { name: 'sid', domain: '.example.com' }],
      ['Network.getAllCookies'],
      ['Storage.getCookies'],
      ['Storage.clearDataForOrigin', { origin: 'https://example.com', storageTypes: 'cookies' }],
      ['Storage.clearDataForOrigin', { origin: 'file:///', storageTypes: 'local_storage' }],
      [
        'Storage.clearDataForStorageKey',
        { storageKey: 'https://a.example/^31https://b.example', storageTypes: 'all' }
      ],
      inTarget('Network.deleteCookies', { name: 'sid', url: 'https://example.com/' }) as [
        string,
        Record<string, unknown>
      ]
    ]

    for (const [method, params] of refused) {
      expect(screenAgentCdpCommand(method, params).refusal, method).toMatch(
        /Network\.deleteCookies|JSON CDP command/
      )
    }
    for (const [method, params] of allowed) {
      expect(screenAgentCdpCommand(method, params), method).toEqual({ refusal: null, params })
    }
    // A duplicate key must not hide a wipe from the check: Chromium gets the command checked here.
    const smuggled = screenAgentCdpCommand('Target.sendMessageToTarget', {
      sessionId: 's1',
      message: '{"id":1,"method":"Network.clearBrowserCookies","method":"Runtime.evaluate"}'
    })
    expect(smuggled).toEqual({
      refusal: null,
      params: { sessionId: 's1', message: '{"id":1,"method":"Runtime.evaluate"}' }
    })
  })
})
