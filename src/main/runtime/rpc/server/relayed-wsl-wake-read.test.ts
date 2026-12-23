// The CLI wakes an idle relayed WSL host with one cheap read. Renamed, unregistered or made
// unrelayable, that read would be refused and no CLI command could wake the host.
import { describe, expect, it } from 'vitest'
import { RELAYED_WSL_WAKE_READ_METHOD } from '../../../../shared/remote-runtime/relay/relayed-wsl-wake-read'
import { CLIENT_UI_METHODS } from '../methods/client-state/client-ui'
import { phoneWakeFor } from '../../../wsl/host-lifecycle/wsl-host-phone-reach'
import { admitRuntimeClientRelay } from './runtime-client-relay-admission'

describe('the relayed WSL wake read', () => {
  it('stays registered, relayable to a paired client’s WSL host, and a call that wakes', async () => {
    const registered = CLIENT_UI_METHODS.find(
      (method) => method.name === RELAYED_WSL_WAKE_READ_METHOD
    )
    expect(registered).toBeDefined()
    expect(registered?.params).toBeNull()
    const admission = await admitRuntimeClientRelay({
      request: {
        method: RELAYED_WSL_WAKE_READ_METHOD,
        executionHost: 'runtime:wsl%3AUbuntu',
        params: undefined
      },
      device: { scope: 'runtime', parentDeviceId: undefined },
      // A paired CLI holds no extra grants.
      callerScope: { kind: 'runtime-paired', grants: [] },
      encrypted: true,
      isOwnWslHost: async () => true,
      methodPolicy: async () =>
        registered ? { permission: registered.permission, share: registered.share } : null
    })
    expect(admission).toEqual({ kind: 'relay', environmentId: 'wsl:Ubuntu' })
    expect(phoneWakeFor(RELAYED_WSL_WAKE_READ_METHOD)).toBe('call')
  })
})
