import { describe, expect, it } from 'vitest'
import { DESKTOP_BROWSER_BRIDGE_CLIENT_CAPABILITIES } from '../../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '../../../../shared/remote-runtime/remote-runtime-client-capabilities'
import { ClientCapabilitiesUpdate } from '../../../../shared/rpc-contract/host-management/runtime-client-capabilities-params'
import { parseRuntimeClientCapabilities } from './runtime-client-capabilities'

describe('parseRuntimeClientCapabilities', () => {
  it('keeps every claim of the desktop browser bridge attach stream', () => {
    // What subscribeRemoteRuntimeTransport sends for desktopBrowserBridge.attach.
    const sent = remoteRuntimeClientCapabilities([
      ...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
      ...DESKTOP_BROWSER_BRIDGE_CLIENT_CAPABILITIES
    ])

    expect(parseRuntimeClientCapabilities(sent)).toEqual(sent)
    expect(ClientCapabilitiesUpdate.safeParse({ clientCapabilities: sent }).success).toBe(true)
  })

  it('claims nothing for a list over the bound', () => {
    const oversized = Array.from({ length: 257 }, (_, index) => `capability.${index}`)

    expect(parseRuntimeClientCapabilities(oversized)).toEqual([])
    expect(ClientCapabilitiesUpdate.safeParse({ clientCapabilities: oversized }).success).toBe(
      false
    )
  })
})
