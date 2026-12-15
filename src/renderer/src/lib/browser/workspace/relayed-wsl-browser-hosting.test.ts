// A paired machine hosts its own WSL host's browser pages and streams them to this desktop, so
// they are never this desktop's to host, even placed on a client and with every capability.
import { describe, expect, it, vi } from 'vitest'
import { BROWSER_CLIENT_HOSTING_RUNTIME_CAPABILITIES } from '../../../../../shared/browser/client-hosting/browser-client-hosting-eligibility'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { isClientHostedBrowserPageHandle } from '@/store/slices/browser/hosts/browser-host-state'
import { runtimeHostsPagesOnThisDesktop } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'

vi.mock('@/app-shell/chrome/desktop-window-chrome', () => ({
  isPairedWebClientWindow: () => false
}))

const relayed = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows-machine',
  hostEnvironmentId: 'wsl:Ubuntu'
})
const statuses = (environmentId: string) =>
  new Map([
    [environmentId, { status: { capabilities: [...BROWSER_CLIENT_HOSTING_RUNTIME_CAPABILITIES] } }]
  ])
const settings = { browserClientHostedRemoteEnabled: true }

describe('browser pages on a paired machine’s WSL host', () => {
  it('streams a page the paired machine placed on itself instead of showing it on another device', () => {
    const placement = {
      kind: 'client' as const,
      browserHostClientId: 'windows-host',
      browserHostGeneration: 1,
      pageHostGeneration: 1
    }
    expect(
      isClientHostedBrowserPageHandle({ environmentId: relayed, remotePageId: 'p', placement })
    ).toBe(false)
    expect(
      isClientHostedBrowserPageHandle({ environmentId: 'server', remotePageId: 'p', placement })
    ).toBe(true)
  })

  it('never predicts this desktop hosts them', () => {
    expect(runtimeHostsPagesOnThisDesktop({ settings }, relayed, statuses(relayed))).toBe(false)
    expect(runtimeHostsPagesOnThisDesktop({ settings }, 'server', statuses('server'))).toBe(true)
  })
})
