import { ensureLocalRuntimeCapabilities } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import {
  runtimeEnvironmentCapabilityProof,
  type RuntimeCapabilityProof
} from '@/runtime/rpc/compatibility/runtime-capability-proof'
import {
  WORKSPACE_CLEANUP_PROFILE_STORAGE_RECLAIM_CAPABILITY,
  WORKSPACE_CLEANUP_PROFILE_STORAGE_EXTENDED_RECLAIM_CAPABILITY
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-profile-storage'

export async function storageReclaimCapabilityProof(
  environmentId: string | null,
  extended = false
): Promise<{ proof: RuntimeCapabilityProof | null; supported: boolean }> {
  const capability = extended
    ? WORKSPACE_CLEANUP_PROFILE_STORAGE_EXTENDED_RECLAIM_CAPABILITY
    : WORKSPACE_CLEANUP_PROFILE_STORAGE_RECLAIM_CAPABILITY
  if (environmentId) {
    const proof = await runtimeEnvironmentCapabilityProof(environmentId, capability)
    return { proof, supported: proof.supported }
  }
  const capabilities = await ensureLocalRuntimeCapabilities()
  return { proof: null, supported: capabilities?.includes(capability) === true }
}
