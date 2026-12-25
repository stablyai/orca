import { expect, it } from 'vitest'
import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { currentAddresses } from './server-address-changes'

it('makes room in a full list without giving up the pinned address', () => {
  const lan = Array.from({ length: 7 }, (_, index) => ({
    id: `lan-${index}`,
    endpoint: `ws://192.168.1.${index + 1}:6768`
  }))
  const saved = {
    hostPublicKeyB64: 'key',
    pairedEndpoint: 'wss://orca.example.com',
    addresses: [{ id: 'paired' }, ...lan],
    pinnedId: 'paired'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the preferred endpoint is read.
  const environment = {
    id: 'server',
    preferredEndpointId: 'ws',
    endpoints: [
      {
        id: 'ws',
        kind: 'websocket',
        endpoint: 'ws://100.64.0.7:6768',
        deviceToken: 'token',
        publicKeyB64: 'key'
      }
    ]
  } as KnownRuntimeEnvironment
  const { addresses, pinnedId } = currentAddresses(environment, saved)

  expect(addresses).toHaveLength(8)
  expect(addresses.find(({ id }) => id === pinnedId)?.endpoint).toBe('wss://orca.example.com')
  expect(addresses.map(({ id }) => id)).not.toContain('lan-6')
})
