import type { OrcaRuntimeService } from '../../../orca-runtime'
import { getIssuedGatewayCert } from '../../db/hosts/host-gateway-cert-store'
import { hostIsPresentAs } from '../../worker-accounts/worker-account-trust'
import { rememberPairing } from './gateway-git-mapping'

export async function currentGatewayCertificatePeer(
  runtime: {
    parts: {
      orchestration: Pick<
        OrcaRuntimeService['parts']['orchestration'],
        'getOrchestrationDb' | 'resolveOrchestrationWorkerServer'
      >
    }
  },
  environmentId: string,
  fingerprint: string
): Promise<string | null> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const cert = getIssuedGatewayCert(db, environmentId)
  if (cert?.certFingerprint !== fingerprint) {
    return null
  }
  const server = await runtime.parts.orchestration
    .resolveOrchestrationWorkerServer(environmentId)
    .catch(() => null)
  if (server?.environmentId !== environmentId || server.peerFingerprint !== cert.peerFingerprint) {
    return null
  }
  if (getIssuedGatewayCert(db, environmentId)?.certFingerprint !== fingerprint) {
    return null
  }
  rememberPairing(environmentId, server.peerFingerprint)
  return hostIsPresentAs(environmentId, server.peerFingerprint) ? server.peerFingerprint : null
}
