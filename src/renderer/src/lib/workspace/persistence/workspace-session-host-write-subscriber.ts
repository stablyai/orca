import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { installFrozenPureClientOverlayOwner } from '@/runtime/workspace-layout/server/frozen-pure-client-overlay-owner'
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
  onReady,
  isWriteHeld,
  waitForWriteHold
}: Pick<
  SessionWriteSubscriberDeps,
  'store' | 'onPersistError' | 'debounceMs' | 'onReady' | 'isWriteHeld' | 'waitForWriteHold'
> & {
  api: SessionApi
  acknowledged: AcknowledgedWorkspaceSessionEntries
}): () => void {
  const stopOverlayOwner = installFrozenPureClientOverlayOwner(store)
  const stopSessionWrites = createSessionWriteSubscriber({
    store,
    onPersistError,
    hasUnkeptDrafts: () => acknowledged.isUnkept('openFilesByWorktree'),
    onPureClientUnfrozen: (environmentId) => {
      acknowledged.forget(toRuntimeExecutionHostId(environmentId))
    },
    debounceMs,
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
  return () => {
    stopSessionWrites()
    stopOverlayOwner()
  }
}
