import { WSL_HOST_RECONNECT_METHOD } from '#shared/remote-runtime/wsl-hosts/wsl-host-reconnect-request'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { WslHostReconnectParams } from '#shared/rpc-contract/host-management/wsl-host-reconnect-params'
import { isRuntimeEnvironmentManuallyDisconnected } from '../../../environments/connectivity/runtime-environment-manual-disconnect'
import { getWslHostPhoneGate } from '../../../../wsl/host-lifecycle/wsl-host-service-instance'
import { defineMethod } from '../../core'

export const WSL_HOST_RECONNECT_METHODS = [
  // Scripts and agents run the CLI, so unlike a paired computer's request it never boots a distro.
  defineMethod({
    name: WSL_HOST_RECONNECT_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WslHostReconnectParams,
    handler: async ({
      environmentId
    }): Promise<RpcResultByMethod[typeof WSL_HOST_RECONNECT_METHOD]> => {
      const gate = getWslHostPhoneGate()
      if (!gate || isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
        return { reconnected: false }
      }
      await gate.requireRunningWithoutStart(environmentId, 'no-boot', 'computer', true)
      return { reconnected: true }
    }
  })
]
