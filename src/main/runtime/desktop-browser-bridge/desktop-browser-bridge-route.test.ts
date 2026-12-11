import { describe, expect, it } from 'vitest'
import type { DesktopBrowserBridgeEvent } from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { DesktopBrowserBridgeRegistry } from './desktop-browser-bridge-registry'
import { routeDesktopBrowserBridgeRpc } from './desktop-browser-bridge-route'

describe('routeDesktopBrowserBridgeRpc browser.wait', () => {
  it('refuses a pause longer than the forward deadline instead of leaving the desktop page busy', async () => {
    const events: DesktopBrowserBridgeEvent[] = []
    const registry = new DesktopBrowserBridgeRegistry()
    registry.attach({
      connectionId: 'connection-1',
      pairedDeviceId: 'device-1',
      capabilities: [],
      emit: (event) => events.push(event)
    })
    await expect(
      routeDesktopBrowserBridgeRpc({
        method: 'browser.wait',
        params: { timeout: 600_000 },
        caller: { kind: 'local-cli' },
        hostEnabled: true,
        registry,
        localBrowserAvailable: false,
        resolveWorkspace: async (selector) => ({ id: selector })
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(events).toEqual([])
  })
})
