import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  readLocalRuntimeCapabilitiesOrUnknown,
  refreshLocalRuntimeCapabilities
} from '../hosts/capabilities/local-runtime-capabilities'
import {
  isCurrentLocalStructuredSessionGeneration,
  latchLocalStructuredSessionRestore,
  localStructuredSessionGeneration
} from './inventory-generation-fence'
import { applyStructuredSessionTabSnapshots } from './snapshot-apply'
import {
  beginStructuredAgentSessionAuthoritativeInventory,
  startStructuredAgentLaunchCancellationCleanup
} from '../../lib/agent-session/launch/structured-agent-session-launch-cancellation'
import { closeStructuredAgentSession } from '../native-chat/requests/structured-agent-session-close'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '../rpc/targets/runtime-worktree-selector'

type StructuredSessionInventoryResponse = {
  snapshots?: RuntimeMobileSessionTabsResult[]
  authoritative?: boolean
}

function isStructuredSessionInventoryResponse(
  value: unknown
): value is StructuredSessionInventoryResponse {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  if (!('snapshots' in value)) {
    return true
  }
  return value.snapshots === undefined || Array.isArray(value.snapshots)
}

function raceRestoreWithAbort(
  restore: Promise<void>,
  signal: AbortSignal | undefined
): Promise<void> {
  if (!signal) {
    return restore
  }
  if (signal.aborted) {
    void restore.catch(() => {})
    return Promise.reject(new Error('structured session restore aborted'))
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('structured session restore aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    restore.then(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

export function restoreLocalStructuredSessionTabsOnce(
  expectedGeneration = localStructuredSessionGeneration(),
  options: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<void> {
  // Capability refresh only seeds later launch routing; inventory does not read it, so parallelize their startup IPC round trips.
  return latchLocalStructuredSessionRestore(() =>
    raceRestoreWithAbort(
      Promise.all([
        readLocalRuntimeCapabilitiesOrUnknown() !== null
          ? Promise.resolve()
          : refreshLocalRuntimeCapabilities(),
        refreshLocalStructuredSessionTabs(expectedGeneration, {
          signal: options.signal,
          timeoutMs: options.timeoutMs
        })
      ]).then(() => undefined),
      options.signal
    )
  )
}

/** Fetch the current host inventory even after the startup restore has settled.
 *
 *  `authoritative` is opt-in and belongs to the repair lane alone: the startup restore stays
 *  fenced exactly as before, so nothing about first paint changes. */
export function refreshLocalStructuredSessionTabs(
  expectedGeneration = localStructuredSessionGeneration(),
  options: { authoritative?: boolean; signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<RuntimeMobileSessionTabsResult[]> {
  if (options.signal?.aborted) {
    return Promise.resolve([])
  }
  // Capture request order before IPC: a reply that began before a close cannot retire its fence.
  const authoritativeInventory = beginStructuredAgentSessionAuthoritativeInventory()
  // Explicit authority can start cleanup before IPC; ordinary refreshes wait for host affirmation or failed retries churn RPCs.
  if (options.authoritative) {
    startStructuredAgentLaunchCancellationCleanup(LOCAL_EXECUTION_HOST_ID, (sessionId) =>
      closeStructuredAgentSession({ kind: 'local' }, sessionId)
    )
  }
  return window.api.runtime
    .call({
      method: 'session.tabs.listAll',
      params: {},
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
    })
    .then((response) => {
      if (options.signal?.aborted) {
        return []
      }
      if (!response.ok) {
        throw new Error('structured session inventory unavailable')
      }
      const result = isStructuredSessionInventoryResponse(response.result) ? response.result : {}
      const snapshots = result.snapshots ?? []
      if (options.authoritative === true || result.authoritative === true) {
        startStructuredAgentLaunchCancellationCleanup(LOCAL_EXECUTION_HOST_ID, (sessionId) =>
          closeStructuredAgentSession({ kind: 'local' }, sessionId)
        )
      }
      if (
        !options.signal?.aborted &&
        isCurrentLocalStructuredSessionGeneration(expectedGeneration)
      ) {
        applyStructuredSessionTabSnapshots(snapshots, undefined, {
          ...options,
          authoritative: options.authoritative === true || result.authoritative === true,
          authoritativeInventory
        })
      }
      return snapshots
    })
}

/** Re-reads one worktree from this machine's host. `reacceptCurrentVersion` is for a window that
 *  removed a chat before the host answered its close: nothing republishes an unchanged list. */
export async function refreshLocalStructuredSessionWorktreeTabs(
  worktreeId: string,
  options: { reacceptCurrentVersion?: boolean } = {}
): Promise<RuntimeMobileSessionTabsResult | null> {
  // Structured chat can be switched off mid-call, which wipes the mirror; a late answer must not re-seed it.
  const expectedGeneration = localStructuredSessionGeneration()
  const snapshot = await callRuntimeRpc<RuntimeMobileSessionTabsResult>(
    { kind: 'local' },
    'session.tabs.list',
    { worktree: toRuntimeWorktreeSelector(worktreeId) }
  )
  if (!isCurrentLocalStructuredSessionGeneration(expectedGeneration)) {
    return null
  }
  applyStructuredSessionTabSnapshots([snapshot], undefined, options)
  return snapshot
}
