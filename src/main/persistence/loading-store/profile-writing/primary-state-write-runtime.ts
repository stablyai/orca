import type { AsyncProfileStateAuthority } from './profile-state-authority'
import type { StoreRuntimeState } from '../store-runtime-state'
import { WORKSPACE_SESSION_DOMAINS } from '../../workspace-session-domains'
import { reportProfileSaveStuck } from './profile-save-stuck-report'

const [LOCAL_SESSION_DOMAIN, HOST_SESSION_DOMAIN] = WORKSPACE_SESSION_DOMAINS

type LoadedSessions = Pick<
  StoreRuntimeState['state'],
  'workspaceSession' | 'workspaceSessionsByHostId'
>

export function initializeLoadedDurableSessionDomains(
  runtime: Pick<StoreRuntimeState, 'changes' | 'load'>,
  loaded: LoadedSessions,
  current: LoadedSessions,
  profileDocumentExisted: boolean
): void {
  const dirty = runtime.changes.dirtyDomains
  if (!profileDocumentExisted || runtime.load.needsSave || dirty === null) {
    return
  }
  if (current.workspaceSession === loaded.workspaceSession && !dirty.has(LOCAL_SESSION_DOMAIN)) {
    runtime.changes.recordSavedSessions([LOCAL_SESSION_DOMAIN])
  }
  if (
    current.workspaceSessionsByHostId === loaded.workspaceSessionsByHostId &&
    !dirty.has(HOST_SESSION_DOMAIN)
  ) {
    runtime.changes.recordSavedSessions([HOST_SESSION_DOMAIN])
  }
}

export function canReuseDurableProfileState(
  runtime: Pick<StoreRuntimeState, 'changes' | 'profileStateAuthority'>,
  stateHash: string
): boolean {
  if (stateHash !== runtime.changes.savedStateHash) {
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
  runtime: Pick<
    StoreRuntimeState,
    'admission' | 'githubCache' | 'profileStateAuthority' | 'saveTimer'
  >,
  error: unknown
): Promise<void> {
  // Throwing callbacks supply no rollback; freeze persistence rather than commit partial edits.
  const alreadyFrozen = runtime.admission.fatalError !== null
  runtime.admission.failMutation(error)
  if (!alreadyFrozen) {
    reportProfileSaveStuck(() => 'change_failed')
  }
  runtime.saveTimer.stop()
  runtime.githubCache.suspend()
  await runtime.githubCache.freezeAndDrain()
  await runtime.profileStateAuthority?.close?.()
}

/** Retires a worker authority whose bundle vanished on disk into an in-process SQLite authority. */
export async function retireWorkerAuthorityForMissingBundle(
  runtime: Pick<
    StoreRuntimeState,
    'admission' | 'profileStateAuthority' | 'replaceRetiredAuthority'
  >,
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
  if (runtime.admission.fatalError) {
    syncAuthority.close?.()
    throw runtime.admission.fatalError
  }
  if (runtime.admission.writesFrozen) {
    syncAuthority.close?.()
    return false
  }
  runtime.replaceRetiredAuthority(syncAuthority)
  return true
}
