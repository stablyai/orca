import { afterEach, expect, it, vi } from 'vitest'
import { setRemoteAccessDisabledByPolicy } from '../../../shared/remote-runtime/remote-access-policy'
import { installRelayHost, type RelayHostOptions } from './relay-host-install'

const created = vi.hoisted(() => vi.fn())
vi.mock('./desktop-relay-service-installer', () => ({
  createDesktopRelayServiceInstaller: created
}))

afterEach(() => setRemoteAccessDisabledByPolicy(false))

it('never starts Relay under the policy, whatever sign-in, wake or pairing ask for later', () => {
  setRemoteAccessDisabledByPolicy(true)
  const setMobileRelayPairingProviderInstaller = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the policy returns before anything else is read.
  const options = {
    runtimeRpc: { setMobileRelayPairingProviderInstaller }
  } as unknown as RelayHostOptions
  const relay = installRelayHost(options)
  relay.accountChanged()
  relay.ensureLive()
  relay.stop()
  expect(created).not.toHaveBeenCalled()
  expect(setMobileRelayPairingProviderInstaller).not.toHaveBeenCalled()
})
