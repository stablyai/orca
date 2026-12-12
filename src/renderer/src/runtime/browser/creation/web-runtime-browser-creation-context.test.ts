// Staging predicts where a new tab's page lives before main answers; a wrong guess swaps the pane.
import { describe, expect, it, vi } from 'vitest'
import { BROWSER_CLIENT_HOSTING_RUNTIME_CAPABILITIES } from '../../../../../shared/browser/client-hosting/browser-client-hosting-eligibility'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeStatuses: () => new Map(),
  runtimeHostStatusEntry: () => ({
    status: { capabilities: [...BROWSER_CLIENT_HOSTING_RUNTIME_CAPABILITIES] }
  })
}))
vi.mock('../../../store/index', () => ({
  useAppStore: { getState: () => ({ settings: { browserClientHostedRemoteEnabled: true } }) }
}))
vi.mock('../../web-session-tabs-sync/identity/web-runtime-session-environment', () => ({
  captureRuntimeEnvironmentCall: () => vi.fn(),
  captureWebSessionIntentOwner: () => ({ pairingRevision: 1 }),
  matchesWebSessionIntentOwner: () => true
}))

import { createWebRuntimeBrowserCreationContext } from './web-runtime-browser-creation-context'

const args = { worktreeId: 'wt', url: 'https://example.com' }

describe('createWebRuntimeBrowserCreationContext', () => {
  it("stages a paired machine's WSL host page as streamed, and a capable server's as hosted here", () => {
    const relayed = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: 'windows-machine',
      hostEnvironmentId: 'wsl:Ubuntu'
    })
    expect(createWebRuntimeBrowserCreationContext(args, relayed).expectsClientHosting).toBe(false)
    expect(createWebRuntimeBrowserCreationContext(args, 'server').expectsClientHosting).toBe(true)
  })
})
