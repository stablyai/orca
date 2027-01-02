import type { ActivityMarkPatch } from '../../shared/agent-status/activity-marks/activity-mark-patch'
import { persistedUIValuesEqual } from '#shared/collections/persisted-ui-equality'
import { validateDesktopUiUpdate } from '#shared/desktop-settings/desktop-ui-update-schema'
import { keepOwnPluginPages, withoutPluginPageIds } from '#shared/ui-chrome/window-chrome-ui-state'
import { isFeatureInteractionId } from '../../shared/feature-education/interactions/feature-interactions'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import { isActualPlainObject } from '#shared/validation/settings-object-guards'
import type { Store } from '../persistence/loading-store/store'
import { isWslMoveWindowWriteHeld } from '../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import { activityMarkRegistryFor } from '../runtime/client/activity-marks/activity-mark-registry'
import { updateStoreUIWithHookTrust } from '../runtime/client/mutate-trusted-orca-hooks'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'

const hostFields = [
  'botSidebarFolders',
  'threadNotificationSnoozes',
  'threadRecords',
  'threadRecordsFloor',
  'mobileAnnouncementsSeen'
] as const

/** Host-only writes should not make every renderer rebuild its repo state. */
export function onlyHostUIChanged(previous: PersistedUIState, next: PersistedUIState): boolean {
  if (
    !hostFields.some(
      (key) =>
        previous[key] !== next[key] || Object.hasOwn(previous, key) !== Object.hasOwn(next, key)
    )
  ) {
    return false
  }
  const before = { ...previous }
  const after = { ...next }
  for (const key of hostFields) {
    delete before[key]
    delete after[key]
  }
  return persistedUIValuesEqual(withoutPluginPageIds(before), withoutPluginPageIds(after))
}

/** The main window's `ui:set`, and in the backend every window's: only the main window may change plugin pages. */
export async function applyMainWindowUIUpdate(
  store: Store,
  updates: Partial<PersistedUIState>,
  fromOtherWindow = false
): Promise<void> {
  // A window a WSL move rewrote under is stale until main reloads it.
  if (isWslMoveWindowWriteHeld()) {
    if (isActualPlainObject(updates) && updates.appRailIntroSeen === true) {
      throw new Error('Cannot record App rail intro while moving workspaces')
    }
    return
  }
  const stored = store.getRawUI()
  const validated = validateDesktopUiUpdate(updates, stored)
  const admitted = fromOtherWindow
    ? { ...validated, ...keepOwnPluginPages(validated, stored) }
    : validated
  if (admitted.trustedOrcaHooks !== undefined) {
    await updateStoreUIWithHookTrust(store, admitted)
  } else {
    store.updateUI(admitted)
  }
  if (admitted.appRailIntroSeen === true) {
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
  }
}

/** Registers the UI state IPC that main and the backend answer identically. */
export function registerSharedUiHandlers(store: Store, registrar: IpcHandleRegistrar): void {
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
