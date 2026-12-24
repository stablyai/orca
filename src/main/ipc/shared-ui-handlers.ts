import { membershipHandler } from '../persistence/applying-settings/sidebar-membership-write'
import type { ActivityMarkPatch } from '../../shared/agent-status/activity-marks/activity-mark-patch'
import { isFeatureInteractionId } from '../../shared/feature-education/interactions/feature-interactions'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import type { Store } from '../persistence/loading-store/store'
import { isWslMoveWindowWriteHeld } from '../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import { activityMarkRegistryFor } from '../runtime/client/activity-marks/activity-mark-registry'
import { applyRendererUIUpdate } from '../runtime/client/mutate-trusted-orca-hooks'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'

/** The main window's `ui:set`, whichever process answers it. */
export async function applyMainWindowUIUpdate(
  store: Store,
  updates: Partial<PersistedUIState>
): Promise<void> {
  // A window a WSL move rewrote under is stale until main reloads it.
  if (isWslMoveWindowWriteHeld()) {
    if (updates.appRailIntroSeen === true) {
      throw new Error('Cannot record App rail intro while moving workspaces')
    }
    return
  }
  await applyRendererUIUpdate(store, updates)
  if (updates.appRailIntroSeen === true) {
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
  }
}

/** Registers the UI state IPC that main and the backend answer identically. */
export function registerSharedUiHandlers(store: Store, registrar: IpcHandleRegistrar): void {
  registrar.handle('ui:saveSidebarMemberships', membershipHandler(store))
  // The window's Activity marks go per key, so a paired device's change to another key is never overwritten.
  registrar.handle('ui:patchActivityMarks', (_event, patch: ActivityMarkPatch, live?: unknown) => {
    if (!isWslMoveWindowWriteHeld()) {
      const liveKeys =
        Array.isArray(live) && live.every((key) => typeof key === 'string') ? live : undefined
      activityMarkRegistryFor(store).apply(patch, liveKeys)
    }
  })

  registrar.handle('ui:recordFeatureInteraction', (_event, id: unknown) => {
    if (!isFeatureInteractionId(id)) {
      throw new Error('invalid_feature_interaction_id')
    }
    return store.recordFeatureInteraction(id)
  })
}
