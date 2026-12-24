import type { BrowserClientPopupStateSnapshot } from '../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import type {
  RuntimeBrowserClientPage,
  RuntimeBrowserClientPopup
} from './runtime-browser-client-page'

export type RuntimeBrowserClientPopupAttachSync = {
  adoptOpener(
    openerBrowserPageId: string,
    previousPageHostGeneration: number,
    snapshots: readonly BrowserClientPopupStateSnapshot[]
  ): void
  finish(snapshots: readonly BrowserClientPopupStateSnapshot[]): void
  cancel(): void
}

export type ActivePopupAttachSync = {
  browserHostClientId: string
  browserHostGeneration: number
  // Tracks live popupState RPCs after `ready` so pre-attach inventory cannot delete or resurrect them.
  liveMutations: Map<string, number>
}

export function remotePopupKey(openerBrowserPageId: string, remotePopupPageId: string): string {
  return `${openerBrowserPageId}\0${remotePopupPageId}`
}

export type PopupSyncStoreHooks = {
  pages: ReadonlyMap<string, RuntimeBrowserClientPage>
  popups: ReadonlyMap<string, RuntimeBrowserClientPopup>
  activeAttachSyncs: Set<ActivePopupAttachSync>
  removePopup(popup: RuntimeBrowserClientPopup): void
  upsertForOpener(
    opener: RuntimeBrowserClientPage,
    update: {
      browserPageId: string
      url: string
      title: string
      loading: boolean
      revision: number
    }
  ): boolean
}

export function createRuntimeBrowserClientPopupAttachSync(
  hooks: PopupSyncStoreHooks,
  browserHostClientId: string,
  browserHostGeneration: number
): RuntimeBrowserClientPopupAttachSync {
  const state: ActivePopupAttachSync = {
    browserHostClientId,
    browserHostGeneration,
    liveMutations: new Map()
  }
  hooks.activeAttachSyncs.add(state)
  let finished = false
  return {
    adoptOpener: (openerBrowserPageId, previousPageHostGeneration, snapshots) => {
      const opener = hooks.pages.get(openerBrowserPageId)
      if (
        !opener ||
        opener.placement.browserHostClientId !== browserHostClientId ||
        opener.placement.browserHostGeneration !== browserHostGeneration
      ) {
        return
      }
      applyAdoptedSnapshots(
        hooks,
        opener,
        previousPageHostGeneration,
        snapshots,
        state.liveMutations
      )
    },
    finish: (snapshots) => {
      if (finished) {
        return
      }
      finished = true
      hooks.activeAttachSyncs.delete(state)
      for (const page of hooks.pages.values()) {
        if (
          page.placement.browserHostClientId === browserHostClientId &&
          page.placement.browserHostGeneration === browserHostGeneration
        ) {
          syncForOpener(hooks, page, snapshots, state.liveMutations)
        }
      }
    },
    cancel: () => {
      if (finished) {
        return
      }
      finished = true
      hooks.activeAttachSyncs.delete(state)
    }
  }
}

function applyAdoptedSnapshots(
  hooks: PopupSyncStoreHooks,
  opener: RuntimeBrowserClientPage,
  previousPageHostGeneration: number,
  snapshots: readonly BrowserClientPopupStateSnapshot[],
  liveMutations: ReadonlyMap<string, number>
): void {
  for (const snapshot of snapshots) {
    if (
      snapshot.openerBrowserPageId !== opener.browserPageId ||
      snapshot.openerPageHostGeneration !== previousPageHostGeneration ||
      hooks.pages.has(snapshot.browserPageId)
    ) {
      continue
    }
    const liveRev = liveMutations.get(remotePopupKey(opener.browserPageId, snapshot.browserPageId))
    if (liveRev !== undefined && liveRev >= snapshot.revision) {
      continue
    }
    try {
      hooks.upsertForOpener(opener, snapshot)
    } catch {}
  }
}

function syncForOpener(
  hooks: PopupSyncStoreHooks,
  opener: RuntimeBrowserClientPage,
  snapshots: readonly BrowserClientPopupStateSnapshot[],
  liveMutations: ReadonlyMap<string, number>
): void {
  const keepRemoteIds = new Set<string>()
  for (const snapshot of snapshots) {
    if (
      snapshot.openerBrowserPageId === opener.browserPageId &&
      snapshot.openerPageHostGeneration === opener.placement.pageHostGeneration &&
      !hooks.pages.has(snapshot.browserPageId)
    ) {
      keepRemoteIds.add(snapshot.browserPageId)
    }
  }
  for (const popup of hooks.popups.values()) {
    if (popup.openerBrowserPageId !== opener.browserPageId) {
      continue
    }
    const key = remotePopupKey(opener.browserPageId, popup.remotePopupPageId)
    if (!keepRemoteIds.has(popup.remotePopupPageId) && !liveMutations.has(key)) {
      hooks.removePopup(popup)
    }
  }
  for (const snapshot of snapshots) {
    if (!keepRemoteIds.has(snapshot.browserPageId)) {
      continue
    }
    const liveRev = liveMutations.get(remotePopupKey(opener.browserPageId, snapshot.browserPageId))
    if (liveRev !== undefined && liveRev >= snapshot.revision) {
      continue
    }
    try {
      hooks.upsertForOpener(opener, snapshot)
    } catch {}
  }
}
