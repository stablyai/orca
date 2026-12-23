import type { AsyncProfileStateAuthority } from './profile-state-authority'
import type { StoreRuntimeState } from '../store-runtime-state'
import {
  freezeAndDrainGithubCacheWrites,
  suspendGithubCachePersistence
} from '../github-cache/github-cache-persistence'
import { WORKSPACE_SESSION_DOMAINS } from '../../workspace-session-domains'

const [LOCAL_SESSION_DOMAIN, HOST_SESSION_DOMAIN] = WORKSPACE_SESSION_DOMAINS
const WORKSPACE_SESSION_DOMAIN_SET: ReadonlySet<string> = new Set(WORKSPACE_SESSION_DOMAINS)

export type PrimaryStateWriteOperationsRuntime = Pick<
  StoreRuntimeState,
  | 'activeViewPreference'
  | 'dataFile'
  | 'dirtyProfileStateDomains'
  | 'durableSessionDomains'
  | 'durableMutationPhase'
  | 'fatalMutationError'
  | 'flushOrThrow'
  | 'runDurableMutation'
  | 'firstPendingSaveAt'
  | 'githubCachePersistTimer'
  | 'lastDurableWriteGeneration'
  | 'lastNonLayoutSessionWriteGeneration'
  | 'lastWrittenStateHash'
  | 'pendingSnapshotFileWork'
  | 'pendingDurabilityCallbacks'
  | 'automationRunsChanges'
  | 'pendingWrite'
  | 'profileMaintenancePending'
  | 'profileStateAuthority'
  | 'protectedSecrets'
  | 'quitPending'
  | 'quitFlushStarted'
  | 'state'
  | 'writeGeneration'
  | 'writeTimer'
  | 'writeTimerKind'
  | 'writesFrozen'
  | 'workspaceSessionWriteListeners'
  | 'workspaceSessionOperationListeners'
  | 'heldLayouts'
>

type Durability = Pick<
  StoreRuntimeState,
  'lastDurableWriteGeneration' | 'pendingDurabilityCallbacks'
>

/** Wait for this write, including a retry or a later write that supersedes it. */
export function afterPrimaryStateWrite(
  runtime: Durability & Pick<StoreRuntimeState, 'writeGeneration'>,
  done: () => void
): void {
  if (runtime.lastDurableWriteGeneration >= runtime.writeGeneration) {
    done()
  } else {
    runtime.pendingDurabilityCallbacks.set(done, runtime.writeGeneration)
  }
}

export function markPrimaryStateWriteDurable(runtime: Durability, generation: number): void {
  runtime.lastDurableWriteGeneration = Math.max(runtime.lastDurableWriteGeneration, generation)
  for (const [done, required] of runtime.pendingDurabilityCallbacks) {
    if (required <= runtime.lastDurableWriteGeneration) {
      runtime.pendingDurabilityCallbacks.delete(done)
      queueMicrotask(done)
    }
  }
}

export function markSessionDomainsDurable(
  runtime: Pick<StoreRuntimeState, 'durableSessionDomains'>,
  committedDomains: ReadonlySet<string> | readonly string[] | null
): void {
  if (committedDomains === null) {
    for (const domain of WORKSPACE_SESSION_DOMAINS) {
      runtime.durableSessionDomains.add(domain)
    }
    return
  }
  for (const domain of committedDomains) {
    if (WORKSPACE_SESSION_DOMAIN_SET.has(domain)) {
      runtime.durableSessionDomains.add(domain)
    }
  }
}

export function initializeLoadedDurableSessionDomains(
  runtime: Pick<
    StoreRuntimeState,
    'loadNeedsSave' | 'dirtyProfileStateDomains' | 'durableSessionDomains'
  >,
  loaded: Pick<StoreRuntimeState['state'], 'workspaceSession' | 'workspaceSessionsByHostId'>,
  current: Pick<StoreRuntimeState['state'], 'workspaceSession' | 'workspaceSessionsByHostId'>,
  profileDocumentExisted: boolean
): void {
  if (
    !profileDocumentExisted ||
    runtime.loadNeedsSave ||
    runtime.dirtyProfileStateDomains === null
  ) {
    return
  }
  if (
    current.workspaceSession === loaded.workspaceSession &&
    !runtime.dirtyProfileStateDomains.has(LOCAL_SESSION_DOMAIN)
  ) {
    runtime.durableSessionDomains.add(LOCAL_SESSION_DOMAIN)
  }
  if (
    current.workspaceSessionsByHostId === loaded.workspaceSessionsByHostId &&
    !runtime.dirtyProfileStateDomains.has(HOST_SESSION_DOMAIN)
  ) {
    runtime.durableSessionDomains.add(HOST_SESSION_DOMAIN)
  }
}

/** True when `sessionDomain` on disk matches memory, even if unrelated domains are pending save. */
export function isSessionDomainDurable(
  runtime: Pick<
    StoreRuntimeState,
    | 'quitFlushStarted'
    | 'lastDurableWriteGeneration'
    | 'writeGeneration'
    | 'dirtyProfileStateDomains'
    | 'durableSessionDomains'
  >,
  sessionDomain: string
): boolean {
  if (runtime.quitFlushStarted) {
    return false
  }
  if (runtime.lastDurableWriteGeneration >= runtime.writeGeneration) {
    return true
  }
  return (
    runtime.dirtyProfileStateDomains !== null &&
    !runtime.dirtyProfileStateDomains.has(sessionDomain) &&
    runtime.durableSessionDomains.has(sessionDomain)
  )
}

/** Record that a non-layout-write-behind edit touched a workspace session domain. */
export function markNonLayoutSessionWrite(
  runtime: Pick<StoreRuntimeState, 'writeGeneration' | 'lastNonLayoutSessionWriteGeneration'>,
  dirtyDomains?: readonly string[] | ReadonlySet<string> | null
): void {
  if (dirtyDomains !== undefined && dirtyDomains !== null) {
    let touchesSession = false
    for (const domain of dirtyDomains) {
      if (WORKSPACE_SESSION_DOMAIN_SET.has(domain)) {
        touchesSession = true
        break
      }
    }
    if (!touchesSession) {
      return
    }
  }
  runtime.lastNonLayoutSessionWriteGeneration = Math.max(
    runtime.lastNonLayoutSessionWriteGeneration,
    runtime.writeGeneration
  )
}

/** True when existing PTY bindings in `sessionDomain` are already durable on disk (layout-only write-behind edits do not alter existing bindings). */
export function areSessionBindingsDurable(
  runtime: Pick<
    StoreRuntimeState,
    | 'quitFlushStarted'
    | 'lastDurableWriteGeneration'
    | 'lastNonLayoutSessionWriteGeneration'
    | 'writeGeneration'
    | 'dirtyProfileStateDomains'
    | 'durableSessionDomains'
  >,
  sessionDomain: string
): boolean {
  if (isSessionDomainDurable(runtime, sessionDomain)) {
    return true
  }
  if (runtime.quitFlushStarted) {
    return false
  }
  return (
    runtime.durableSessionDomains.has(sessionDomain) &&
    runtime.lastDurableWriteGeneration >= runtime.lastNonLayoutSessionWriteGeneration
  )
}

export function canReuseDurableProfileState(
  runtime: Pick<StoreRuntimeState, 'lastWrittenStateHash' | 'profileStateAuthority'>,
  stateHash: string
): boolean {
  if (stateHash !== runtime.lastWrittenStateHash) {
    return false
  }
  const authority = runtime.profileStateAuthority
  if (authority?.asynchronous) {
    throw new Error('Live profile persistence requires an awaited revision check')
  }
  if (authority && !authority.assertCurrentRevision) {
    return false
  }
  authority?.assertCurrentRevision?.()
  return true
}

export async function stopAfterFailedPrimaryStateMutation(
  runtime: PrimaryStateWriteOperationsRuntime,
  error: unknown
): Promise<void> {
  // Throwing callbacks supply no rollback; freeze persistence rather than commit partial edits.
  runtime.writesFrozen = true
  runtime.quitFlushStarted = true
  runtime.fatalMutationError = error instanceof Error ? error : new Error(String(error))
  if (runtime.writeTimer) {
    clearTimeout(runtime.writeTimer)
    runtime.writeTimer = null
  }
  runtime.writeTimerKind = null
  suspendGithubCachePersistence(runtime)
  await freezeAndDrainGithubCacheWrites(runtime)
  await runtime.profileStateAuthority?.close?.()
}

/** Retires a worker authority whose bundle vanished on disk into an in-process SQLite authority. */
export async function retireWorkerAuthorityForMissingBundle(
  runtime: Pick<StoreRuntimeState, 'profileStateAuthority' | 'fatalMutationError' | 'writesFrozen'>,
  authority: AsyncProfileStateAuthority
): Promise<boolean> {
  if (!authority.retireToSyncAuthority) {
    return false
  }
  const syncAuthority = await authority.retireToSyncAuthority()
  if (runtime.profileStateAuthority !== authority) {
    syncAuthority.close?.()
    return false
  }
  if (runtime.fatalMutationError) {
    syncAuthority.close?.()
    throw runtime.fatalMutationError
  }
  if (runtime.writesFrozen) {
    syncAuthority.close?.()
    return false
  }
  runtime.profileStateAuthority = syncAuthority
  return true
}
