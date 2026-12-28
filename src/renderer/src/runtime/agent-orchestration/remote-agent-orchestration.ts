// A remote host's Dispatches live on it, so its worker lineage is read from it and stored under it.

import { isRemovedRuntimeEnvironmentId } from '@/store/host-catalog/removed-runtime-host-rows'
import { useAppStore } from '@/store'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  isRestoredLineage,
  type AgentStatusOrchestrationContext
} from '../../../../shared/agent-status/contracts/agent-status-types'
import { parseOrchestration } from '../../../../shared/agent-status/store/agent-status-store-status-codec'
import {
  AGENT_ACTIVITY_ORCHESTRATION_MAX_CONTEXTS,
  AGENT_ACTIVITY_ORCHESTRATION_METHOD
} from '../../../../shared/rpc-contract/agent-activity/agent-activity-params'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { isPlainRecord } from '../../../../shared/validation/plain-record'
import { noteWorktreeLifecycleChanged } from './worktree-lifecycle-sync'

type HostRead = {
  reading: boolean
  queued: boolean
  /** The connection that answered method_not_found; a host only gains the method by restarting. */
  unsupportedAt: number | null
  /** Last revision applied from this host on `revisionAt`'s connection; reset on reconnect or store clear. */
  revision: number | null
  revisionAt: number | null
  hadContexts: boolean
  retryTimer: ReturnType<typeof setTimeout> | null
}

// A failed read retries twice, still in the background; the next host event or reconnect reads again after.
const RETRY_DELAYS_MS = [1_000, 4_000]
const MAX_PANE_KEY_LENGTH = 512
// A busy host writes Dispatches back to back; one trailing read answers the whole burst.
const CHANGE_DEBOUNCE_MS = 250
const changeTimers = new Map<string, ReturnType<typeof setTimeout>>()

const reads = new Map<string, HostRead>()

/** The host wrote a Dispatch: re-read once its burst of writes settles. */
export function noteRemoteAgentOrchestrationChanged(environmentId: string): void {
  noteWorktreeLifecycleChanged(toRuntimeExecutionHostId(environmentId))
  clearTimeout(changeTimers.get(environmentId))
  changeTimers.set(
    environmentId,
    setTimeout(() => {
      changeTimers.delete(environmentId)
      refreshRemoteAgentOrchestration(environmentId)
    }, CHANGE_DEBOUNCE_MS)
  )
}

/** Re-read one host's contexts, coalescing overlaps; a host without the method waits for a new connection. */
export function refreshRemoteAgentOrchestration(environmentId: string): void {
  let read = reads.get(environmentId)
  if (!read) {
    read = {
      reading: false,
      queued: false,
      unsupportedAt: null,
      revision: null,
      revisionAt: null,
      hadContexts: false,
      retryTimer: null
    }
    reads.set(environmentId, read)
  }
  if (read.unsupportedAt !== null) {
    if (read.unsupportedAt === getRuntimeEnvironmentConnectionGeneration(environmentId)) {
      return
    }
    read.unsupportedAt = null
  }
  if (read.reading) {
    read.queued = true
    return
  }
  clearRetry(read)
  void readHost(environmentId, read, 0)
}

function clearRetry(read: HostRead): void {
  if (read.retryTimer) {
    clearTimeout(read.retryTimer)
    read.retryTimer = null
  }
}

function hostRemoved(environmentId: string): boolean {
  const removed = useAppStore.getState().removedRuntimeEnvironmentIds
  return removed !== undefined && isRemovedRuntimeEnvironmentId(environmentId, removed)
}

/** Only well-formed contexts under bounded keys, at most the host-side cap; a malformed reply reads as none. */
export function parseRemoteAgentOrchestration(
  result: unknown
): Record<string, AgentStatusOrchestrationContext> {
  const contexts: Record<string, AgentStatusOrchestrationContext> = Object.fromEntries([])
  if (!isPlainRecord(result) || !isPlainRecord(result.contexts)) {
    return contexts
  }
  const restored = isPlainRecord(result.restoredContexts) ? result.restoredContexts : {}
  let count = 0
  for (const source of [result.contexts, restored]) {
    for (const [key, value] of Object.entries(source)) {
      if (count >= AGENT_ACTIVITY_ORCHESTRATION_MAX_CONTEXTS) {
        return contexts
      }
      const context = key.length <= MAX_PANE_KEY_LENGTH ? parseOrchestration(value) : null
      if (
        !context ||
        (source === restored && (Object.hasOwn(contexts, key) || !isRestoredLineage(context)))
      ) {
        continue
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: parseOrchestration checked every field of the context type.
      contexts[key] = context as AgentStatusOrchestrationContext
      count += 1
    }
  }
  return contexts
}

function parseRevision(result: unknown): number | null {
  if (!isPlainRecord(result)) {
    return null
  }
  return typeof result.revision === 'number' &&
    Number.isInteger(result.revision) &&
    result.revision >= 0
    ? result.revision
    : null
}

async function readHost(environmentId: string, read: HostRead, attempt: number): Promise<void> {
  if (hostRemoved(environmentId)) {
    reads.delete(environmentId)
    return
  }
  read.reading = true
  let failed = false
  const hostId = toRuntimeExecutionHostId(environmentId)
  const connectionGeneration = getRuntimeEnvironmentConnectionGeneration(environmentId)
  const hasCachedContexts =
    useAppStore.getState().remoteAgentOrchestrationByHost[hostId] !== undefined
  const sinceRevision =
    read.revision !== null &&
    read.revisionAt === connectionGeneration &&
    (!read.hadContexts || hasCachedContexts)
      ? read.revision
      : undefined
  try {
    const result = await callRuntimeRpc<unknown>(
      { kind: 'environment', environmentId },
      AGENT_ACTIVITY_ORCHESTRATION_METHOD,
      sinceRevision !== undefined ? { sinceRevision } : undefined,
      // Event-driven bookkeeping: never wake an idle host or count as user activity.
      { suppressFeatureInteraction: true, background: true }
    )
    // A host removed mid-read must not leave its lineage behind.
    if (!hostRemoved(environmentId)) {
      const revision = parseRevision(result)
      const unchanged = isPlainRecord(result) && result.unchanged === true
      if (unchanged && sinceRevision !== undefined) {
        if (revision !== null) {
          read.revision = revision
          read.revisionAt = connectionGeneration
        }
      } else {
        const contexts = parseRemoteAgentOrchestration(result)
        useAppStore.getState().setRuntimeAgentOrchestrationByPaneKey(contexts, hostId)
        read.revision = revision
        read.revisionAt = revision !== null ? connectionGeneration : null
        read.hadContexts = Object.keys(contexts).length > 0
      }
    }
  } catch (error) {
    // An older host has no such method; its rows stay flat as before rather than being asked again.
    if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
      read.unsupportedAt = getRuntimeEnvironmentConnectionGeneration(environmentId)
      watchUnsupportedHosts()
    } else {
      failed = true
    }
  } finally {
    read.reading = false
  }
  if (hostRemoved(environmentId)) {
    reads.delete(environmentId)
    return
  }
  if (read.unsupportedAt !== null) {
    return
  }
  if (read.queued) {
    read.queued = false
    void readHost(environmentId, read, 0)
    return
  }
  const delay = failed ? RETRY_DELAYS_MS[attempt] : undefined
  if (delay !== undefined) {
    read.retryTimer = setTimeout(() => {
      read.retryTimer = null
      void readHost(environmentId, read, attempt + 1)
    }, delay)
  }
}

let stopWatchingUnsupportedHosts: (() => void) | null = null

/** Re-ask a method-less host once it reconnects, whichever lands first; unwatched when none remain. */
function watchUnsupportedHosts(): void {
  if (stopWatchingUnsupportedHosts) {
    return
  }
  stopWatchingUnsupportedHosts = useAppStore.subscribe(() => {
    let waiting = false
    for (const [environmentId, read] of reads) {
      if (read.unsupportedAt === null) {
        continue
      }
      if (hostRemoved(environmentId)) {
        clearRetry(read)
        reads.delete(environmentId)
        continue
      }
      // A disconnect also bumps the generation; only a host that is reachable again is re-asked.
      if (
        read.unsupportedAt === getRuntimeEnvironmentConnectionGeneration(environmentId) ||
        !readRuntimeStatuses().get(environmentId)?.status
      ) {
        waiting = true
        continue
      }
      refreshRemoteAgentOrchestration(environmentId)
    }
    if (!waiting) {
      stopWatchingUnsupportedHosts?.()
      stopWatchingUnsupportedHosts = null
    }
  })
}
