import { type ServeReadiness, serveNotices } from '../../server/serve-readiness'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { buildServePairingReadiness } from '../../server/serve-pairing-readiness'
import type { OrcadHealth } from '../diagnostics/orcad-health'
import type { OrcadOptions } from './orcad-start-contract'

export async function buildOrcadServeReadiness(input: {
  options: OrcadOptions
  runtime: { getRuntimeId: () => string; getStatus: () => RuntimeStatus }
  rpc: Pick<
    OrcaRuntimeRpcServer,
    'getWebSocketEndpoint' | 'createPairingOffer' | 'getDeviceRegistry' | 'getE2EEPublicKey'
  >
  collectHealth: () => Promise<OrcadHealth>
}): Promise<ServeReadiness> {
  return {
    runtimeId: input.runtime.getRuntimeId(),
    // orcad never joins a coordinator itself; only a join file in its environment makes it a worker.
    ...(await buildServePairingReadiness(input.options, input.rpc, null)),
    // WSL CLI reconciliation runs only in desktop launch, so no repair is pending here.
    managedWslCliReconciliation: 'settled',
    // Deployers inspect readiness health to reject hosts whose terminal daemon is unavailable.
    health: await input.collectHealth(),
    notices: serveNotices(input.runtime.getStatus())
  }
}
