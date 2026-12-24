import type { BrowserClientPopupStateSnapshot } from '../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import {
  sameRuntimeBrowserPlacement,
  type RuntimeBrowserClientPlacement
} from '../../../../shared/browser/client-hosting/runtime-browser-placement'
import { BrowserError } from '../../../browser/browser-error'
import { toWireWorkspaceId } from '../../session-tabs/person/person-workspace-target'
import type {
  RuntimeBrowserClientPage,
  RuntimeBrowserClientPopup
} from './runtime-browser-client-page'

export type ResolvedClientPopupAutomationTarget = {
  opener: RuntimeBrowserClientPage
  targetBrowserPageId: string
  remotePopupPageId: string
  publicPopupPageId: string
}

export async function resolveClientPopupAutomationTarget(
  popup: RuntimeBrowserClientPopup | undefined,
  getOpener: (browserPageId: string) => RuntimeBrowserClientPage | undefined,
  requestedWorktree: string | undefined,
  resolveWorkspace: (selector: string) => Promise<{ id: string }>
): Promise<ResolvedClientPopupAutomationTarget | undefined> {
  if (!popup) {
    return undefined
  }
  const opener = getOpener(popup.openerBrowserPageId)
  if (!opener) {
    return undefined
  }
  if (requestedWorktree) {
    const workspace = await resolveWorkspace(requestedWorktree)
    if (toWireWorkspaceId(opener.workspaceId) !== workspace.id) {
      throw new BrowserError(
        'browser_tab_not_found',
        `Browser page ${popup.browserPageId} was not found in this worktree`
      )
    }
  }
  return {
    opener,
    targetBrowserPageId: popup.remotePopupPageId,
    remotePopupPageId: popup.remotePopupPageId,
    publicPopupPageId: popup.browserPageId
  }
}

export function remapClientPopupAutomationResult(
  result: unknown,
  remotePopupPageId: string | undefined,
  publicPopupPageId: string | undefined
): unknown {
  if (
    publicPopupPageId &&
    remotePopupPageId &&
    publicPopupPageId !== remotePopupPageId &&
    result &&
    typeof result === 'object' &&
    !Array.isArray(result) &&
    'browserPageId' in result &&
    result.browserPageId === remotePopupPageId
  ) {
    return { ...result, browserPageId: publicPopupPageId }
  }
  return result
}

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
  // Openers retired or profile-switched after attach sync began must not re-import pre-switch snapshots.
  retiredOpeners: Set<string>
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

type AdoptedOpenerBinding = Readonly<{
  previousPageHostGeneration: number
  placement: RuntimeBrowserClientPlacement
  browserProfileId: string
  executionHostKey: string
  workspaceId: string
  pairedDeviceId?: string
}>

function sameAdoptedOpenerBinding(
  opener: RuntimeBrowserClientPage,
  adopted: AdoptedOpenerBinding
): boolean {
  return (
    sameRuntimeBrowserPlacement(opener.placement, adopted.placement) &&
    opener.browserProfileId === adopted.browserProfileId &&
    opener.executionHostKey === adopted.executionHostKey &&
    opener.workspaceId === adopted.workspaceId &&
    opener.pairedDeviceId === adopted.pairedDeviceId
  )
}

export function createRuntimeBrowserClientPopupAttachSync(
  hooks: PopupSyncStoreHooks,
  browserHostClientId: string,
  browserHostGeneration: number
): RuntimeBrowserClientPopupAttachSync {
  const state: ActivePopupAttachSync = {
    browserHostClientId,
    browserHostGeneration,
    liveMutations: new Map(),
    retiredOpeners: new Set()
  }
  const adoptedByOpener = new Map<string, AdoptedOpenerBinding>()
  hooks.activeAttachSyncs.add(state)
  let finished = false
  return {
    adoptOpener: (openerBrowserPageId, previousPageHostGeneration, snapshots) => {
      if (finished) {
        return
      }
      const opener = hooks.pages.get(openerBrowserPageId)
      if (
        !opener ||
        opener.placement.browserHostClientId !== browserHostClientId ||
        opener.placement.browserHostGeneration !== browserHostGeneration
      ) {
        return
      }
      state.retiredOpeners.delete(openerBrowserPageId)
      adoptedByOpener.set(openerBrowserPageId, {
        previousPageHostGeneration,
        placement: opener.placement,
        browserProfileId: opener.browserProfileId,
        executionHostKey: opener.executionHostKey,
        workspaceId: opener.workspaceId,
        pairedDeviceId: opener.pairedDeviceId
      })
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
          if (state.retiredOpeners.has(page.browserPageId)) {
            adoptedByOpener.delete(page.browserPageId)
            syncForOpener(hooks, page, [], state.liveMutations, undefined)
            continue
          }
          const adopted = adoptedByOpener.get(page.browserPageId)
          const adoptedPreviousGeneration =
            adopted && sameAdoptedOpenerBinding(page, adopted)
              ? adopted.previousPageHostGeneration
              : undefined
          if (adopted && adoptedPreviousGeneration === undefined) {
            adoptedByOpener.delete(page.browserPageId)
          }
          syncForOpener(hooks, page, snapshots, state.liveMutations, adoptedPreviousGeneration)
        }
      }
      adoptedByOpener.clear()
    },
    cancel: () => {
      if (finished) {
        return
      }
      finished = true
      adoptedByOpener.clear()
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
  liveMutations: ReadonlyMap<string, number>,
  adoptedPreviousGeneration?: number
): void {
  const keepRemoteIds = new Set<string>()
  const matchingSnapshots: BrowserClientPopupStateSnapshot[] = []
  for (const snapshot of snapshots) {
    const matchesGeneration =
      snapshot.openerPageHostGeneration === opener.placement.pageHostGeneration ||
      (adoptedPreviousGeneration !== undefined &&
        snapshot.openerPageHostGeneration === adoptedPreviousGeneration)
    if (
      snapshot.openerBrowserPageId === opener.browserPageId &&
      matchesGeneration &&
      !hooks.pages.has(snapshot.browserPageId)
    ) {
      keepRemoteIds.add(snapshot.browserPageId)
      matchingSnapshots.push(snapshot)
    }
  }
  for (const popup of hooks.popups.values()) {
    if (popup.openerBrowserPageId !== opener.browserPageId) {
      continue
    }
    const key = remotePopupKey(opener.browserPageId, popup.remotePopupPageId)
    const matchesOpener =
      sameRuntimeBrowserPlacement(popup.placement, opener.placement) &&
      popup.browserProfileId === opener.browserProfileId &&
      popup.executionHostKey === opener.executionHostKey
    if (
      !matchesOpener ||
      (!keepRemoteIds.has(popup.remotePopupPageId) && !liveMutations.has(key))
    ) {
      hooks.removePopup(popup)
    }
  }
  for (const snapshot of matchingSnapshots) {
    const liveRev = liveMutations.get(remotePopupKey(opener.browserPageId, snapshot.browserPageId))
    if (liveRev !== undefined && liveRev >= snapshot.revision) {
      continue
    }
    try {
      hooks.upsertForOpener(opener, snapshot)
    } catch {}
  }
}
