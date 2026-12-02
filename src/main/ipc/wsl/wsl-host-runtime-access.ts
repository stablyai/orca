import { callRuntimeEnvironment } from '../runtime-environments/requests/runtime-environment-transport-routing'
import { isRemoteRuntimeConnectionReady } from '../runtime-environments/connections/runtime-environment-request-connections'
import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getPreferredPairedRuntimeConnection } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { requestOrcadTerminalCensus } from '../../managed-server/lifecycle/orcad-terminal-census-client'
import type { WslHostRuntimeAccess } from '../../wsl/host-lifecycle/wsl-host-server-stop'
import { wslHostClientInstanceId } from '../../wsl/host-lifecycle/wsl-host-client-instance'
import { readWslHostPeerDesktops } from '../../wsl/host-lifecycle/wsl-host-peer-desktops'
import { RemoteRuntimeRequestConnection } from '../../../shared/remote-runtime/requests/remote-runtime-request-connection'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import {
  ORCAD_MANAGED_STOP_FENCE_RUNTIME_CAPABILITY,
  ORCAD_TERMINAL_CENSUS_RUNTIME_CAPABILITY,
  ORCAD_WSL_EXPLICIT_STOP_RUNTIME_CAPABILITY
} from '../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import {
  ORCAD_TERMINAL_CENSUS_METHOD,
  OrcadTerminalCensusSchema,
  UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { ORCAD_DECLARE_CLIENT_METHOD } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-peer-desktops-contract'

const WSL_STOP_RPC_TIMEOUT_MS = 15_000

export function wslHostRuntimeAccess(getUserDataPath: () => string): WslHostRuntimeAccess {
  return {
    isReady: async (environmentId) =>
      isRemoteRuntimeConnectionReady(
        environmentId,
        getPreferredPairedRuntimeConnection(
          await resolveEnvironment(getUserDataPath(), environmentId)
        )
      ),
    call: async (environmentId, method, params) => {
      const response = await callRuntimeEnvironment(
        getUserDataPath(),
        environmentId,
        method,
        params
      )
      if (!response.ok) {
        throw new Error(response.error.message)
      }
      return response.result
    },
    census: async (environmentId) =>
      requestOrcadTerminalCensus(
        getPreferredPairedRuntimeConnection(
          await resolveEnvironment(getUserDataPath(), environmentId)
        ),
        0
      ),
    openStop: async (environmentId, localPort, current) => {
      const paired = getPreferredPairedRuntimeConnection(
        await resolveEnvironment(getUserDataPath(), environmentId)
      )
      const endpoint = new URL(paired.endpoint)
      if (!current() || endpoint.hostname !== '127.0.0.1' || endpoint.port !== String(localPort)) {
        throw new Error('Orca could not match this host’s pairing to its live WSL connection.')
      }
      const socket = new RemoteRuntimeRequestConnection(
        paired,
        ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
      )
      try {
        const status = await socket.request<RuntimeStatus>(
          'status.get',
          undefined,
          WSL_STOP_RPC_TIMEOUT_MS
        )
        if (
          !status.ok ||
          !status.result.runtimeId ||
          status._meta.runtimeId !== status.result.runtimeId
        ) {
          throw new Error('Orca could not verify which server is answering for this WSL host.')
        }
        const { runtimeId, capabilities = [] } = status.result
        const supportsWslStop = capabilities.includes(ORCAD_WSL_EXPLICIT_STOP_RUNTIME_CAPABILITY)
        const call = async (
          method: string,
          params: unknown,
          timeoutMs = WSL_STOP_RPC_TIMEOUT_MS
        ) => {
          // Only the first status request may dial. A lost socket cannot reopen the stopped host.
          if (!current() || !socket.isReady()) {
            throw new Error('The paired WSL connection changed during the stop.')
          }
          const response = await socket.request<unknown>(method, params, timeoutMs)
          if (!current() || response._meta?.runtimeId !== runtimeId) {
            throw new Error('The serving WSL instance changed during the stop.')
          }
          if (!response.ok) {
            throw new Error(response.error.message)
          }
          return response.result
        }
        const clientInstanceId = wslHostClientInstanceId()
        if (supportsWslStop) {
          await call(ORCAD_DECLARE_CLIENT_METHOD, { clientInstanceId })
        }
        return {
          runtimeId,
          capabilities,
          call,
          close: () => socket.close(),
          census: async (options = {}) => {
            if (
              !capabilities.includes(ORCAD_TERMINAL_CENSUS_RUNTIME_CAPABILITY) ||
              (options.admissionFenceId &&
                !capabilities.includes(ORCAD_MANAGED_STOP_FENCE_RUNTIME_CAPABILITY))
            ) {
              return UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
            }
            const explicit = options.admissionFenceId && supportsWslStop
            const legacyPeerRecheck =
              options.admissionFenceId && options.closeAdmissionForMs !== 0 && !explicit
            try {
              if (
                legacyPeerRecheck &&
                (await readWslHostPeerDesktops(call, undefined, capabilities)).kind === 'shared'
              ) {
                return UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
              }
              const census = OrcadTerminalCensusSchema.parse(
                await call(ORCAD_TERMINAL_CENSUS_METHOD, {
                  activatedAt: 0,
                  ...options,
                  ...(explicit ? { wslExplicitStop: { runtimeId, clientInstanceId } } : {})
                })
              )
              return { ...census, answered: true }
            } catch {
              return UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
            }
          }
        }
      } catch (error) {
        socket.close()
        throw error
      }
    }
  }
}
