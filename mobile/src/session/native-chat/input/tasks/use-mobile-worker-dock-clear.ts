import { useCallback } from 'react'
import * as z from 'zod'
import {
  bindDeferredRpcOperation,
  defineRpcOperation
} from '../../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useOptionalHostProtocolGates } from '../../../../components/host-connection/host-protocol-gates-context'
import { useRouteRelaysCapability } from '../../../../worktree/execution-hosts/workspace-server-context'
import {
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_MOBILE_WORKER_DOCK_CLEAR_RUNTIME_CAPABILITY
} from '../../../../../../src/shared/orchestration/orchestration-runtime-capabilities'
import {
  workerDockClearable,
  type WorkerDockEntry
} from '../../../../../../src/shared/orchestration/dock/worker-dock'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../../../src/shared/agent-session/identity/orca-session-address'
import { errorMessage } from '../../../../../../src/shared/errors/error-message'

/** Clears the settled failures it is given; resolves to why it failed, or null once the host took it. */
export type MobileWorkerDockClear = (workers: readonly WorkerDockEntry[]) => Promise<string | null>

// An orchestration write, so it carries the contract version.
const ACKNOWLEDGE_OPTIONS = {
  timeoutMs: 15_000,
  envelope: { orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION }
}

const acknowledge = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.worker-dock-acknowledge',
    method: 'orchestration.workerDockAcknowledge',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('worker-dock-acknowledge', z.looseObject({ acknowledged: z.boolean() }))
  })
)

/** The desktop dock's Clear failed, from the phone; null unless the host, and any paired desktop
 *  relaying to it, routes it for a phone. */
export function useMobileWorkerDockClear({
  client,
  sessionId
}: {
  client: RpcClient | null
  sessionId: string | null
}): MobileWorkerDockClear | null {
  const hostRoutes =
    useOptionalHostProtocolGates()?.hostCapabilities.includes(
      ORCHESTRATION_MOBILE_WORKER_DOCK_CLEAR_RUNTIME_CAPABILITY
    ) === true
  // A relaying desktop checks its own route list before forwarding.
  const relayRoutes = useRouteRelaysCapability(
    ORCHESTRATION_MOBILE_WORKER_DOCK_CLEAR_RUNTIME_CAPABILITY
  )
  const supported = hostRoutes && relayRoutes
  const party = sessionId && isOrcaSessionId(sessionId) ? formatOrcaSessionAddress(sessionId) : null
  const clear = useCallback(
    async (workers: readonly WorkerDockEntry[]): Promise<string | null> => {
      const settlements = workers.flatMap((worker) =>
        workerDockClearable(worker)
          ? [{ dispatchId: worker.dispatchId, settlement: worker.settlement }]
          : []
      )
      if (!client || !party || !settlements.length) {
        return null
      }
      try {
        // The host takes at most 1000 settlements a call.
        for (let offset = 0; offset < settlements.length; offset += 1000) {
          acknowledge.interpret(
            await acknowledge.request(
              client,
              { party, settlements: settlements.slice(offset, offset + 1000), acknowledged: true },
              ACKNOWLEDGE_OPTIONS
            )
          )
        }
        return null
      } catch (error) {
        return errorMessage(error)
      }
    },
    [client, party]
  )
  return supported && party ? clear : null
}
