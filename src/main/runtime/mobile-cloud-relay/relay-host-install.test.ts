import { expect, it, vi } from 'vitest'
import type { OrcaRuntimeRpcServer } from '../rpc/server/runtime-rpc'
import { installRelayHost } from './relay-host-install'

it('returns an inert host without registering a relay when Orca Cloud is unavailable', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this inert-host test only supplies the two relay provider setters the policy gate may touch.
  const runtimeRpc = {
    setMobileRelayPairingProviderInstaller: vi.fn(),
    setMobileRelayPairingProvider: vi.fn()
  } as unknown as OrcaRuntimeRpcServer

  const host = installRelayHost({
    runtimeRpc,
    userDataPath: '/tmp/kairo-cloud-boundary',
    appVersion: '0.0.0',
    whenNetworkReady: Promise.resolve(),
    isFenced: () => false,
    onStatus: vi.fn()
  })
  host.accountChanged()
  host.signOutStarted()
  host.ensureLive()
  host.fence()
  host.stop()

  expect(runtimeRpc.setMobileRelayPairingProviderInstaller).not.toHaveBeenCalled()
  expect(runtimeRpc.setMobileRelayPairingProvider).not.toHaveBeenCalled()
})
