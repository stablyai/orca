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

it('refuses to guess between paired desktops and resumes with a single desktop', async () => {
  const registry = new DesktopBrowserBridgeRegistry()
  const destinations: string[] = []
  const attach = (pairedDeviceId: string, connectionId: string) => {
    const caller = { pairedDeviceId, connectionId }
    const attachment = registry.attach({
      ...caller,
      emit(event) {
        if (event.type === 'request') {
          destinations.push(connectionId)
          registry.settle(caller, {
            attachmentId: attachment.attachmentId,
            requestId: event.requestId,
            ok: true,
            result: connectionId
          })
        }
      }
    })
    return attachment
  }
  const route = () =>
    routeDesktopBrowserBridgeRpc({
      method: 'browser.wait',
      params: {},
      caller: { kind: 'local-cli' },
      hostEnabled: true,
      registry,
      localBrowserAvailable: true,
      resolveWorkspace: async (selector) => ({ id: selector })
    })
  const first = attach('desktop-a', 'first')
  await expect(route()).resolves.toEqual({ handled: true, result: 'first' })
  const second = attach('desktop-b', 'second')
  await expect(route()).rejects.toMatchObject({ code: 'desktop_browser_bridge_ambiguous' })
  expect(destinations).toEqual(['first'])
  second.detach()
  const reconnected = attach('desktop-a', 'reconnected')
  await expect(route()).resolves.toEqual({ handled: true, result: 'reconnected' })
  reconnected.detach()
  await expect(route()).resolves.toEqual({ handled: true, result: 'first' })
  expect(destinations).toEqual(['first', 'reconnected', 'first'])
  first.detach()
})
