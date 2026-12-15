import { describe, expect, it } from 'vitest'
import { screenAgentCdpCommand } from './cdp-agent-storage-wipe-guard'

type Command = [string, Record<string, unknown>?]

const inTarget = (method: string, params?: Record<string, unknown>): Command => [
  'Target.sendMessageToTarget',
  { sessionId: 's1', message: JSON.stringify({ id: 1, method, params }) }
]

describe('screenAgentCdpCommand', () => {
  it('refuses profile-wide cookie wipes and forwards scoped deletes and reads', () => {
    const refused: Command[] = [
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
      inTarget('Network.clearBrowserCookies'),
      ['Target.sendMessageToTarget', { sessionId: 's1', message: '{not json' }]
    ]
    const allowed: Command[] = [
      ['Network.deleteCookies', { name: 'sid', domain: '.example.com' }],
      ['Network.getAllCookies'],
      ['Storage.getCookies'],
      ['Storage.clearDataForOrigin', { origin: 'https://example.com', storageTypes: 'cookies' }],
      ['Storage.clearDataForOrigin', { origin: 'file:///', storageTypes: 'local_storage' }],
      [
        'Storage.clearDataForStorageKey',
        { storageKey: 'https://a.example/^31https://b.example', storageTypes: 'all' }
      ],
      inTarget('Network.deleteCookies', { name: 'sid', url: 'https://example.com/' })
    ]

    for (const [method, params] of refused) {
      expect(screenAgentCdpCommand(method, params).refusal, method).not.toBeNull()
    }
    for (const [method, params] of allowed) {
      expect(screenAgentCdpCommand(method, params), method).toEqual({ refusal: null, params })
    }
    // Chromium scopes by the origin parsed here, not by its own reading of the raw string.
    expect(
      screenAgentCdpCommand('Storage.clearDataForOrigin', {
        origin: 'https://Example.com:443/path?q',
        storageTypes: 'cookies'
      })
    ).toEqual({
      refusal: null,
      params: { origin: 'https://example.com', storageTypes: 'cookies' }
    })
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
