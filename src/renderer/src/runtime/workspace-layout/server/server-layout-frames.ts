// Capable paired main draws workspace layout from frames, with exactly one writer at a time.
// layout.remoteClient.v1 servers fan out from desktop main's single upstream stream, consume terminalHandle directly,
// scope layout.reportView by windowKey, and keep cached layouts read-only across transient disconnects without handBack().

import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { sameValues } from './server-layout-frame-routing-inputs'
import { createServerStreamReconciler } from './server-layout-stream-policy'
import {
  runtimeStatusSubscriptionsFor,
  subscribeStoreWithStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import { pruneDesktopCreatedServerTabs } from '@/store/workspace-layout/frames/desktop-created-server-tabs'
import { isFrameDrawnServerWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { openServerFrames, type FramesStore } from './server-layout-frame-stream'

/** Opens one stream per reachable server advertising the capability; reopens on a new runtime or
 *  pairing, and closes when the server is removed or stops advertising it. */
export function installServerLayoutFrames(store: FramesStore): () => void {
  // Paired web has no desktop main to fan out layout.subscribe({ environmentId }) from.
  if (isWebClientLocation()) {
    return () => {}
  }
  // Before any frame: a held tab the restored session no longer has must not come back.
  pruneDesktopCreatedServerTabs(store.getState())
  const streams = createServerStreamReconciler(
    () => runtimeStatusSubscriptionsFor(store).readStatuses(),
    (environmentId, inherited, onRefused) =>
      openServerFrames(store, environmentId, inherited, onRefused)
  )
  let inputs: unknown[] = []
  const reconcile = (state: AppState, statuses: RuntimeStatuses): void => {
    const next = [state.runtimeEnvironments, statuses]
    if (sameValues(next, inputs)) {
      return
    }
    inputs = next
    streams.reconcile(state.runtimeEnvironments, statuses)
  }
  reconcile(store.getState(), runtimeStatusSubscriptionsFor(store).readStatuses())
  const stop = subscribeStoreWithStatuses(store, (state, _previous, statuses) =>
    reconcile(state, statuses)
  )
  return () => {
    stop()
    streams.closeAll()
  }
}

let installed: (() => void) | null = null

/** After restore: each capable paired server's workspaces draw from its stream from now on. */
export function showServerLayoutFrames(): void {
  if (isWebClientLocation()) {
    return
  }
  // Kept for the document's life: a re-run boot reuses the streams already open.
  installed ??= installServerLayoutFrames(useAppStore)
  if (import.meta.env.MODE === 'e2e') {
    window.__isFrameDrawnServerWorkspaceE2E = isFrameDrawnServerWorkspace
  }
}
