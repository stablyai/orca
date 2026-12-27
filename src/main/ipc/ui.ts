import { ipcMain, type WebContents } from 'electron'
import { resolveNativeChatAppearanceSettings } from '../../shared/native-chat/settings/native-chat-appearance-settings'
import {
  APP_MENU_SELECTION_ACTION_METHODS,
  isAppMenuSelectionAction
} from '../../shared/ui-chrome/app-menu-selection-action'
import { persistedUIValuesEqual } from '../../shared/collections/persisted-ui-equality'
import type { FoldChange } from '../../shared/window-ownership/project-folds'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import {
  hasSharedPersistedUIChange,
  mergeFoldChanges,
  overlayWindowChromeUIState,
  partitionSecondaryUIUpdates,
  snapshotWindowChromeUIState,
  type WindowChromeUIState
} from '../../shared/ui-chrome/window-chrome-ui-state'
import {
  fullAppWindows,
  senderIs,
  windowOfSender,
  type AppWindowKind
} from '../window/app-window-registry'
import { resolveSenderWindow, sendToMainWindow } from '../window/app-window-routing'
import { getLoadedBrowserHub } from '../browser/hub/browser-hub-loader'
import { takeProjectFoldRequest } from '../runtime/window-ownership/project-folds'
import {
  invalidateRendererPayloads,
  pendingRendererPayload
} from '../window/renderer-relays/renderer-reply-request'
import { appWindowList } from '../window/window-list/app-window-list-coordinator'
import type { WindowListUIStore } from '../window/window-list/window-list-metadata'
import { scheduleRebuildAppMenu } from '../menu/app-menu-rebuild-scheduler'
import type { Store } from '../persistence/loading-store/store'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import { isWslMoveWindowWriteHeld } from '../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import {
  isFullTrustRendererSender,
  type FullTrustRendererSender
} from './renderer-requests/main-renderer-sender-trust'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'
import { applyMainWindowUIUpdate, registerSharedUiHandlers } from './shared-ui-handlers'
import { consumePendingNativePaste } from '../window/editing/app-menu-paste-request'
import {
  onCommittedStoreTrustedOrcaHooks,
  updateStoreUIWithHookTrust,
  withCommittedStoreTrustedOrcaHooks
} from '../runtime/client/mutate-trusted-orca-hooks'

const UI_JIRA_FILTER_IPC_CHANNELS = [
  'ui:getJiraQuickFilters',
  'ui:setJiraQuickFilters',
  'ui:getJiraSavedFilters',
  'ui:mutateJiraSavedFilters'
] as const

export type SecondaryWindowUIStore = Pick<WindowListUIStore, 'get' | 'seed' | 'update'>

function resolveSecondaryBaseChrome(
  store: Store,
  sharedUI: PersistedUIState,
  kind: AppWindowKind
): WindowChromeUIState {
  const base: WindowChromeUIState = {
    ...snapshotWindowChromeUIState(sharedUI),
    nativeChatFontSize: resolveNativeChatAppearanceSettings(
      store.getSettings().nativeChatAppearance
    ).fontSize
  }
  if (kind === 'tab') {
    return {
      ...base,
      sidebarOpen: false,
      rightSidebarOpen: false
    }
  }
  return base
}

function registerProjectFolds(store: Store, windowUIStore: SecondaryWindowUIStore): void {
  // A read must not seed a secondary window's other preferences as ui:get does.
  let foldRevision = 0
  ipcMain.handle('ui:projectFolds', (event, requestId: string, observed: (string | null)[]) => {
    const sender = windowOfSender(event.sender)
    if (
      !sender ||
      sender.kind === 'tab' ||
      !isFullTrustUIRendererMainFrame(event) ||
      isWslMoveWindowWriteHeld() ||
      !Array.isArray(observed)
    ) {
      return
    }
    const payload = pendingRendererPayload('ui:projectFoldsReply', requestId, event.sender)
    const request = payload && takeProjectFoldRequest(payload)
    if (!request) {
      return
    }
    const { windowKey, collapsed } = request.payload
    const keys = request.confirm(sender.windowKey, observed)
    const main = windowKey === MAIN_WINDOW_KEY
    const read = () => (main ? store.getUI() : windowUIStore.get(windowKey))
    const current = read()
    if (current?.groupBy !== 'repo' || !current.collapsedGroups) {
      return
    }
    const key = keys[0]
    if (collapsed !== undefined) {
      if (!key || keys.length !== 1) {
        return
      }
      if (current.collapsedGroups.includes(key) !== collapsed) {
        const patch = mergeFoldChanges(
          { collapsedGroups: collapsed ? [key] : [] },
          [key],
          current.collapsedGroups
        )
        if (main) {
          store.updateUI(patch)
        } else {
          windowUIStore.update(windowKey, patch)
        }
      }
    }
    const groups = read()?.collapsedGroups
    if (!groups) {
      return
    }
    const saved = new Set(groups)
    request.states = keys.map((key) => (key === null ? null : saved.has(key)))
    if (collapsed !== undefined && request.states[0] === collapsed) {
      foldRevision += 1
      return foldRevision
    }
    return undefined
  })
}

/** Registers shared UI state and native actions scoped to the requesting trusted renderer. */
export function registerUIHandlers(
  store: Store,
  options?: { windowUIStore?: SecondaryWindowUIStore }
): void {
  const windowUIStore = options?.windowUIStore ?? appWindowList.ui
  let lastBroadcastUI: PersistedUIState = withCommittedStoreTrustedOrcaHooks(store, store.getUI())

  const broadcastUI = (rawUI: PersistedUIState): void => {
    const ui = withCommittedStoreTrustedOrcaHooks(store, rawUI)
    const previousUI = lastBroadcastUI
    lastBroadcastUI = ui
    // No window reads the phone's folder copy, and each send makes a window rebuild its repo state.
    if (
      previousUI.botSidebarFolders !== ui.botSidebarFolders &&
      persistedUIValuesEqual({ ...previousUI, botSidebarFolders: ui.botSidebarFolders }, ui)
    ) {
      return
    }
    sendToMainWindow('ui:stateChanged', ui)
    // Secondary windows own their chrome state; skip broadcasts that only touched main's chrome fields.
    if (!hasSharedPersistedUIChange(previousUI, ui)) {
      return
    }
    for (const entry of fullAppWindows()) {
      if (entry.windowKey === MAIN_WINDOW_KEY || entry.window.isDestroyed()) {
        continue
      }
      const windowUI =
        windowUIStore.get(entry.windowKey) ??
        windowUIStore.seed(
          entry.windowKey,
          resolveSecondaryBaseChrome(store, previousUI, entry.kind)
        )
      try {
        entry.window.webContents.send('ui:stateChanged', overlayWindowChromeUIState(ui, windowUI))
      } catch {
        // Ignore send to a closing secondary window.
      }
    }
  }
  store.onUIChanged(broadcastUI)
  onCommittedStoreTrustedOrcaHooks(store, broadcastUI)

  registerLazyIpcHandleGroup(UI_JIRA_FILTER_IPC_CHANNELS, async (ipc) => {
    const { registerUiJiraFilterHandlers } = await import('./ui-jira-filters-ipc')
    registerUiJiraFilterHandlers(store, ipc)
  })
  ipcMain.handle('ui:get', (event) => {
    const sharedUI = withCommittedStoreTrustedOrcaHooks(store, store.getUI())
    const senderWindow = windowOfSender(event.sender)
    if (senderWindow && senderWindow.windowKey !== MAIN_WINDOW_KEY) {
      const windowUI = windowUIStore.seed(
        senderWindow.windowKey,
        resolveSecondaryBaseChrome(store, sharedUI, senderWindow.kind)
      )
      return overlayWindowChromeUIState(sharedUI, windowUI)
    }
    return sharedUI
  })

  registerProjectFolds(store, windowUIStore)

  type UIUpdate = Partial<PersistedUIState>
  ipcMain.handle('ui:set', async (event, args: UIUpdate, foldChange?: FoldChange) => {
    if (!isWslMoveWindowWriteHeld()) {
      const senderWindow = windowOfSender(event.sender)
      if (foldChange === 'groupBy') {
        invalidateRendererPayloads('ui:projectFoldsReply', event.sender)
      }
      if (senderWindow && senderWindow.windowKey !== MAIN_WINDOW_KEY) {
        const { perWindow, shared } = partitionSecondaryUIUpdates(args)
        // Update this window's own chrome before shared updates so any resulting broadcast preserves it.
        if (Object.keys(perWindow).length > 0) {
          const current =
            windowUIStore.get(senderWindow.windowKey) ??
            windowUIStore.seed(
              senderWindow.windowKey,
              resolveSecondaryBaseChrome(store, store.getUI(), senderWindow.kind)
            )
          windowUIStore.update(
            senderWindow.windowKey,
            foldChange
              ? mergeFoldChanges(perWindow, foldChange, current.collapsedGroups)
              : perWindow
          )
          if ('statusBarVisible' in perWindow) {
            scheduleRebuildAppMenu()
          }
          if ('uiZoomLevel' in perWindow) {
            // Undo Electron copying the secondary window's UI zoom onto its embedded browser webviews.
            getLoadedBrowserHub()?.browserSiteDisplayController.reapplyZoom(
              senderWindow.webContentsId
            )
          }
        }
        if (Object.keys(shared).length > 0) {
          if (shared.trustedOrcaHooks !== undefined) {
            await updateStoreUIWithHookTrust(store, shared)
          } else {
            store.updateUI(shared)
          }
        }
        return
      }
    }
    await applyMainWindowUIUpdate(
      store,
      foldChange ? mergeFoldChanges(args, foldChange, store.getUI().collapsedGroups) : args
    )
  })

  registerSharedUiHandlers(store, ipcMain)
  registerNativeUIHandlers()
}

/** Registers Store-free native paste and selection IPC handlers shared by main and backend modes. */
export function registerNativeUIHandlers(): () => void {
  // A popout's native paste can reach images and files, so it may only answer a paste main requested.
  const canRunNativePaste = (sender: WebContents): boolean =>
    isFullTrustUIRenderer(sender) ||
    (senderIs(sender, 'dashboard') && consumePendingNativePaste(sender))

  ipcMain.removeAllListeners('ui:performNativePaste')
  ipcMain.on('ui:performNativePaste', (event, payload?: { mode?: unknown }) => {
    if (!canRunNativePaste(event.sender)) {
      return
    }
    // Unclaimed app-menu paste falls back only to the requesting window.
    const webContents = resolveSenderWindow(event.sender)?.webContents
    if (payload?.mode === 'paste-and-match-style') {
      webContents?.pasteAndMatchStyle()
      return
    }
    webContents?.paste()
  })

  ipcMain.removeHandler('ui:performNativeSelectionAction')
  ipcMain.handle('ui:performNativeSelectionAction', (event, action: unknown): boolean => {
    try {
      if (
        !isAppMenuSelectionAction(action) ||
        event.sender.isDestroyed() ||
        (!isFullTrustUIRenderer(event.sender) && !senderIs(event.sender, 'dashboard'))
      ) {
        return false
      }
      const window = resolveSenderWindow(event.sender)
      if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
        return false
      }
      window.webContents[APP_MENU_SELECTION_ACTION_METHODS[action]]()
      return true
    } catch {
      return false
    }
  })

  return () => {
    ipcMain.removeAllListeners?.('ui:performNativePaste')
    ipcMain.removeHandler?.('ui:performNativeSelectionAction')
  }
}

/** True for any full-trust app window renderer (main, workspace, project, tab). */
export function isFullTrustUIRenderer(sender: FullTrustRendererSender): boolean {
  return isFullTrustRendererSender(sender)
}

export function isFullTrustUIRendererMainFrame(event: {
  sender: FullTrustRendererSender & { mainFrame: unknown }
  senderFrame: unknown
}): boolean {
  return (
    isFullTrustUIRenderer(event.sender) &&
    event.senderFrame != null &&
    event.senderFrame === event.sender.mainFrame
  )
}
