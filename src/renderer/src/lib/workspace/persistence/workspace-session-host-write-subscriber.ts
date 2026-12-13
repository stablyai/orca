import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  createSessionWriteSubscriber,
  type SessionWriteSubscriberDeps
} from './session-write-subscriber'
import type { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import { patchWorkspaceSessionByHost, type SessionApi } from './workspace-session-host-persistence'
import { patchWorkspaceSessionEntriesByHost } from './workspace-session-keyed-host-write'

export function subscribeWorkspaceSessionHostWrites({
  store,
  api,
  acknowledged,
  onPersistError,
  debounceMs,
  interactionQuietMs,
  maxWaitMs,
  getLastInteractionAt,
  now,
  onReady,
  isWriteHeld,
  waitForWriteHold
}: Pick<
  SessionWriteSubscriberDeps,
  | 'store'
  | 'onPersistError'
  | 'debounceMs'
  | 'interactionQuietMs'
  | 'maxWaitMs'
  | 'getLastInteractionAt'
  | 'now'
  | 'onReady'
  | 'isWriteHeld'
  | 'waitForWriteHold'
> & {
  api: SessionApi
  acknowledged: AcknowledgedWorkspaceSessionEntries
}): () => void {
  return createSessionWriteSubscriber({
    store,
    onPersistError,
    onPureClientUnfrozen: (environmentId) => {
      acknowledged.forget(toRuntimeExecutionHostId(environmentId))
    },
    debounceMs,
    interactionQuietMs,
    maxWaitMs,
    getLastInteractionAt,
    now,
    onReady,
    isWriteHeld,
    waitForWriteHold,
    persist: ({ patch, fields }) =>
      patchWorkspaceSessionByHost(api, patch, store.getState(), acknowledged, fields).written,
    persistKeyed:
      api.patchEntries &&
      ((fields, build) =>
        patchWorkspaceSessionEntriesByHost(api, fields, build, store.getState(), acknowledged))
  })
}
