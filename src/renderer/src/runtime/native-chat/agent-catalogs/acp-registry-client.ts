import {
  ACP_REGISTRY_INSTALL_METHOD,
  ACP_REGISTRY_LIST_METHOD,
  ACP_REGISTRY_PROBE_METHOD,
  ACP_REGISTRY_REMOVE_RUNTIME_METHOD,
  type AcpRegistryCatalogResult,
  type AcpRegistryDistributionKind,
  type AcpRegistryInstallResult,
  type AcpRegistryProbeResult
} from '#shared/acp/acp-registry-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'

const ACP_REGISTRY_INSTALL_RESPONSE_TIMEOUT_MS = 11 * 60_000
const ACP_REGISTRY_PROBE_RESPONSE_TIMEOUT_MS = 30_000

export function isAcpRegistryMethodUnsupported(error: unknown): boolean {
  return error instanceof RuntimeRpcCallError && error.code === 'method_not_found'
}

export function readAcpRegistryCatalog(
  target: RuntimeClientTarget
): Promise<AcpRegistryCatalogResult> {
  return callRuntimeRpc<AcpRegistryCatalogResult>(target, ACP_REGISTRY_LIST_METHOD, {})
}

export function installAcpRegistryAgent(
  target: RuntimeClientTarget,
  params: {
    registryId: string
    distribution: AcpRegistryDistributionKind
    env?: Readonly<Record<string, string>>
  }
): Promise<AcpRegistryInstallResult> {
  return callRuntimeRpc<AcpRegistryInstallResult>(target, ACP_REGISTRY_INSTALL_METHOD, params, {
    responseTimeoutMs: ACP_REGISTRY_INSTALL_RESPONSE_TIMEOUT_MS
  })
}

export function probeAcpRegistryAgent(
  target: RuntimeClientTarget,
  params: {
    command: string
    args: readonly string[]
    env?: Readonly<Record<string, string>>
  }
): Promise<AcpRegistryProbeResult> {
  return callRuntimeRpc<AcpRegistryProbeResult>(target, ACP_REGISTRY_PROBE_METHOD, params, {
    responseTimeoutMs: ACP_REGISTRY_PROBE_RESPONSE_TIMEOUT_MS
  })
}

export async function removeAcpRegistryRuntime(
  target: RuntimeClientTarget,
  registryId: string
): Promise<void> {
  try {
    await callRuntimeRpc(target, ACP_REGISTRY_REMOVE_RUNTIME_METHOD, { registryId })
  } catch (error) {
    if (isAcpRegistryMethodUnsupported(error)) {
      return
    }
    throw error
  }
}
