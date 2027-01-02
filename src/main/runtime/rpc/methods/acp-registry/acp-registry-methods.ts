// Official ACP Registry catalog lookup and managed binary installation on this host.

import {
  ACP_REGISTRY_INSTALL_METHOD,
  ACP_REGISTRY_LIST_METHOD,
  ACP_REGISTRY_PROBE_METHOD,
  ACP_REGISTRY_REMOVE_RUNTIME_METHOD,
  type AcpRegistryCatalogResult,
  type AcpRegistryInstallResult,
  type AcpRegistryProbeResult
} from '#shared/acp/acp-registry-types'
import {
  AcpRegistryInstallParams,
  AcpRegistryListParams,
  AcpRegistryProbeParams,
  AcpRegistryRemoveRuntimeParams
} from '#shared/rpc-contract/acp-registry/acp-registry-params'
import { listAcpRegistryCatalog } from '../../../../acp/registry/acp-registry-catalog'
import { probeCustomAcpAgent } from '../../../../acp/registry/acp-registry-probe'
import { customAcpLaunchAtHome } from '../../../../acp/launch/custom-acp-launch-spec'
import { customAcpRegistryEntries } from '../../../../acp/launch/custom-acp-launch-registry'
import {
  installCustomAcpRegistryAgent,
  removeCustomAcpRegistryRuntime
} from '../../../../acp/registry/custom-acp-registry-install'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import { defineMethod, notShared } from '../../core'

export const ACP_REGISTRY_METHODS = [
  defineMethod({
    name: ACP_REGISTRY_LIST_METHOD,
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: AcpRegistryListParams,
    handler: async (): Promise<AcpRegistryCatalogResult> => listAcpRegistryCatalog()
  }),
  defineMethod({
    name: ACP_REGISTRY_INSTALL_METHOD,
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: AcpRegistryInstallParams,
    handler: async (params, { runtime }): Promise<AcpRegistryInstallResult> => {
      const { customCliAgents } = runtime.parts.host.requireStore().getSettings()
      const existingAgents = customAcpRegistryEntries().map((entry) => entry.config)
      return installCustomAcpRegistryAgent({
        registryId: params.registryId,
        distribution: params.distribution,
        dataDirectory: getProfileUserDataPath(),
        existingAgents,
        customCliIds: (customCliAgents ?? []).map((agent) => agent.id),
        ...(params.env ? { env: params.env } : {})
      })
    }
  }),
  defineMethod({
    name: ACP_REGISTRY_REMOVE_RUNTIME_METHOD,
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: AcpRegistryRemoveRuntimeParams,
    handler: async (params): Promise<{ removed: true }> => {
      await removeCustomAcpRegistryRuntime(getProfileUserDataPath(), params.registryId)
      return { removed: true }
    }
  }),
  defineMethod({
    name: ACP_REGISTRY_PROBE_METHOD,
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: AcpRegistryProbeParams,
    handler: async (params): Promise<AcpRegistryProbeResult> =>
      probeCustomAcpAgent(customAcpLaunchAtHome(params))
  })
] as const
