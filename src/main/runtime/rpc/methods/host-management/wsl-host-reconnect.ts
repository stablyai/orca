import { WSL_HOST_RECONNECT_METHOD } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-reconnect-request'
import { WslHostReconnectParams } from '../../../../../shared/rpc-contract/host-management/wsl-host-reconnect-params'
import { isRuntimeEnvironmentManuallyDisconnected } from '../../../../ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect'
import { getWslHostPhoneGate } from '../../../../wsl/host-lifecycle/wsl-host-service-instance'
import { defineMethod } from '../../core'

export const WSL_HOST_RECONNECT_METHODS = [
  // Held to what a paired computer's own request may do: the same gate, no-boot connect and cap.
  defineMethod({
    name: WSL_HOST_RECONNECT_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    params: WslHostReconnectParams,
    handler: async ({ environmentId }) => {
      const gate = getWslHostPhoneGate()
      if (!gate || isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
        return { reconnected: false }
      }
      await gate.requireRunningWithoutStart(environmentId, 'call', 'computer', true)
      return { reconnected: true }
    }
  })
]
