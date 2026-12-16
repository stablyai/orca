import { useCallback, useMemo, useRef, useState } from 'react'
import * as z from 'zod'
import {
  bindDeferredRpcOperation,
  defineRpcOperation
} from '../../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../../../src/shared/agent-session/identity/orca-session-address'
import { triggerSelection } from '../../../../platform/haptics/haptics'

const stopWorker = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.worker-dock-stop',
    method: 'orchestration.workerDockStop',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('worker-dock-stop', z.unknown())
  })
)

const acknowledge = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.worker-dock-acknowledge',
    method: 'orchestration.workerDockAcknowledge',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('worker-dock-acknowledge', z.unknown())
  })
)

export type MobileWorkerDockActions = {
  /** Dispatches whose Stop or Clear is on its way. */
  pending: ReadonlySet<string>
  stop: (dispatchId: string) => void
  /** Clears failed workers from the dock, as the desktop's Clear does. */
  clear: (settled: readonly { dispatchId: string; settlement: string }[]) => void
}

const NONE: ReadonlySet<string> = new Set()

/** Stop and Clear for a coordinator chat's workers, sent as the person: the host refuses agents. */
export function useMobileWorkerDockActions({
  client,
  connState,
  sessionId,
  onError
}: {
  client: RpcClient | null
  connState: ConnectionState
  sessionId: string | null
  onError: (message: string) => void
}): MobileWorkerDockActions | null {
  const party = sessionId && isOrcaSessionId(sessionId) ? formatOrcaSessionAddress(sessionId) : null
  const [pending, setPending] = useState<ReadonlySet<string>>(NONE)
  // Closes same-frame double taps before the pending state renders.
  const pendingRef = useRef<ReadonlySet<string>>(NONE)
  const update = useCallback((ids: readonly string[], on: boolean) => {
    const next = new Set(pendingRef.current)
    ids.forEach((id) => (on ? next.add(id) : next.delete(id)))
    pendingRef.current = next
    setPending(next)
  }, [])
  const run = useCallback(
    (ids: readonly string[], request: (rpc: RpcClient, at: string) => Promise<unknown>) => {
      if (!client || !party || ids.some((id) => pendingRef.current.has(id))) {
        return
      }
      triggerSelection()
      update(ids, true)
      void request(client, party)
        .catch((error: unknown) => onError(error instanceof Error ? error.message : String(error)))
        .finally(() => update(ids, false))
    },
    [client, party, update, onError]
  )
  const stop = useCallback(
    (dispatchId: string) =>
      run([dispatchId], (rpc, at) => stopWorker.request(rpc, { party: at, dispatch: dispatchId })),
    [run]
  )
  const clear = useCallback(
    (settled: readonly { dispatchId: string; settlement: string }[]) =>
      run(
        settled.map((entry) => entry.dispatchId),
        (rpc, at) =>
          acknowledge.request(rpc, {
            party: at,
            settlements: settled.map(({ dispatchId, settlement }) => ({ dispatchId, settlement })),
            acknowledged: true
          })
      ),
    [run]
  )
  const usable = client !== null && party !== null && connState === 'connected'
  return useMemo(() => (usable ? { pending, stop, clear } : null), [usable, pending, stop, clear])
}
