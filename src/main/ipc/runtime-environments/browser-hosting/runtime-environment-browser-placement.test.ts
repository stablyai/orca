import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

const mocks = vi.hoisted(() => ({
  resolveEnvironment: vi.fn(),
  getRuntimeEnvironmentStatus: vi.fn(),
  startHost: vi.fn(),
  closeHost: vi.fn()
}))

vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: mocks.resolveEnvironment
}))
vi.mock('../status/runtime-environment-status-probe', () => ({
  getRuntimeEnvironmentStatus: mocks.getRuntimeEnvironmentStatus
}))
vi.mock('../connectivity/runtime-environment-manual-disconnect', () => ({
  isRuntimeEnvironmentManuallyDisconnected: () => false
}))
vi.mock(
  '../../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime',
  () => ({
    startPairedRuntimeBrowserClientHost: mocks.startHost,
    closePairedRuntimeBrowserClientHostEnvironment: mocks.closeHost
  })
)

import { prepareRuntimeEnvironmentBrowserPlacement } from './runtime-environment-browser-placement'

describe('prepareRuntimeEnvironmentBrowserPlacement', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // The real store only knows environments this client paired with itself.
    mocks.resolveEnvironment.mockImplementation(async (_path: string, selector: string) => {
      throw new Error(`Unknown environment: ${selector}`)
    })
  })

  // 'client' too: an explicit move here gets server back, which the renderer refuses as unavailable.
  it.each(['auto', 'client'] as const)(
    "places a paired machine's WSL host pages on that machine (%s) without touching the store or probing",
    async (preference) => {
      const selector = toRelayedWslHostEnvironmentId({
        pairedEnvironmentId: 'machine-1',
        hostEnvironmentId: 'wsl:Ubuntu'
      })

      await expect(
        prepareRuntimeEnvironmentBrowserPlacement('/user-data', {
          selector,
          expectedPairingRevision: 3,
          preference,
          enabled: true
        })
      ).resolves.toEqual({ kind: 'server' })
      expect(mocks.resolveEnvironment).not.toHaveBeenCalled()
      expect(mocks.getRuntimeEnvironmentStatus).not.toHaveBeenCalled()
      expect(mocks.startHost).not.toHaveBeenCalled()
    }
  )

  it('still resolves an ordinary selector through the store', async () => {
    await expect(
      prepareRuntimeEnvironmentBrowserPlacement('/user-data', {
        selector: 'machine-1',
        preference: 'auto',
        enabled: true
      })
    ).rejects.toThrow('Unknown environment: machine-1')
  })
})
