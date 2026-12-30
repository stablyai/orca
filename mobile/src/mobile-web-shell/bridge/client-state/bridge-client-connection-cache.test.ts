import { expect, it, vi } from 'vitest'

vi.mock('../../../host-credentials/pairing-keychain', () => ({
  readPairingKeychainItem: async () => null,
  writePairingKeychainItem: async () => {},
  deletePairingKeychainItem: async () => {}
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {} }
}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

import { sharedAgentBridgeRoutes } from '../../../bots/shared-agents/shared-agent-call-routing'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import { createStableLogicalRpcClient } from '../../../transport/connection/stable-logical-rpc-client'
import { createFakeRpcClient } from '../../test-support/bridge-host-test-fakes'
import {
  createBridgePortPair,
  disposeBridgePortPair
} from '../test-support/bridge-port-pair-test-harness'

// The shell's own client stack, so a layer that drops the refusal fails here.
function openPage() {
  let state: ConnectionState = 'disconnected'
  const session = createFakeRpcClient({ getState: () => state })
  const logical = createStableLogicalRpcClient(session, 'relay')
  const { client } = sharedAgentBridgeRoutes(logical, 'host-a')
  const pair = createBridgePortPair({ rpc: client })
  const heard: string[] = []
  const hear = () =>
    heard.push(`${pair.client.getState()}${pair.client.isPairingRejected() ? ', refused' : ''}`)
  pair.client.onStateChange(hear)
  pair.client.onConnectionPathChange(hear)
  const move = (next: ConnectionState) => {
    state = next
    session.pushState(next)
  }
  return { logical, pair, heard, move }
}

it('tells the page of a Relay refusal, and not again on a drop after the phone is accepted', async () => {
  const { logical, pair, heard, move } = openPage()
  try {
    await pair.flush()
    logical.setPairingRejected(true)
    await pair.flush()
    move('connected')
    await pair.flush()
    move('disconnected')
    await pair.flush()
    expect(heard).toEqual(['disconnected', 'disconnected, refused', 'connected', 'disconnected'])
  } finally {
    await disposeBridgePortPair(pair)
  }
})

it('opens under an app that omits the refusal, and hears one that only a repeated init carries', async () => {
  const { logical, pair, heard } = openPage()
  const { isPairingRejected } = pair.rpc
  // An older app has no such getter, so its snapshots carry no field.
  pair.rpc.isPairingRejected = undefined
  try {
    logical.setPairingRejected(true)
    await pair.flush()
    expect(heard).toEqual(['disconnected'])

    pair.rpc.isPairingRejected = isPairingRejected
    pair.host.publishStorage()
    await pair.flush()
    pair.host.publishStorage()
    await pair.flush()
    expect(heard).toEqual(['disconnected', 'disconnected, refused'])
  } finally {
    await disposeBridgePortPair(pair)
  }
})
