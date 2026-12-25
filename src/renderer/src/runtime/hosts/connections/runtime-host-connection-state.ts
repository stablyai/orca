import type { RuntimeHostStatusSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { REMOTE_RUNTIME_CONNECT_FAILURE_PHRASE } from '../../../../../shared/remote-runtime/remote-runtime-connect-bound'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'

import type { RuntimeHostConnectionState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'

// Shared so the execution host registry folds a relayed WSL copy on the same verdict bot listings use.
export { runtimeHostConnectionStateForEntry } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'

/**
 * Only this verdict earns the destructive glyph. 'checking' and 'reconnecting' are
 * unverifiable, not down, per docs/agents-md-refs/ssh-execution-boundary.md.
 */
export function isDisconnectedRuntimeHostState(state: RuntimeHostConnectionState): boolean {
  return state === 'disconnected'
}

/** Checked at least once, with no live socket and no verified answer, so a request would only wait out the
 *  connect bound. Transport, not the status verdict, decides: a ready socket whose status probe keeps
 *  failing must not flip in and out of this on every retry. A host still on its first check is asked. */
export function isRuntimeHostKnownUnreachable(
  snapshot: RuntimeHostStatusSnapshot | undefined
): boolean {
  return Boolean(
    snapshot?.checkedAt && snapshot.transport !== 'ready' && snapshot.verification !== 'verified'
  )
}

/** What a request to such a host would fail with, given without dialling it. */
export function knownUnreachableRuntimeHostError(method: string): RuntimeRpcCallError {
  return new RuntimeRpcCallError({
    id: method,
    ok: false,
    error: {
      code: 'remote_runtime_unavailable',
      message: `${REMOTE_RUNTIME_CONNECT_FAILURE_PHRASE}.`
    }
  })
}
