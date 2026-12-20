import { withSetupScriptPromptDismissals } from '../../shared/workspace-setup/setup-script-prompt-dismissals'
import { ipcMain, type WebContents } from 'electron'
import { resolveNativeChatAppearanceSettings } from '../../shared/native-chat/settings/native-chat-appearance-settings'
import { persistedUIValuesEqual } from '../../shared/collections/persisted-ui-equality'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import {
  hasSharedPersistedUIChange,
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
import { appWindowList } from '../window/window-list/app-window-list-coordinator'
import type { WindowListUIStore } from '../window/window-list/window-list-metadata'
import { scheduleRebuildAppMenu } from '../menu/app-menu-rebuild-scheduler'
import type { Store } from '../persistence/loading-store/store'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import { isFeatureInteractionId } from '../../shared/feature-education/interactions/feature-interactions'
import { isWslMoveWindowWriteHeld } from '../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import {
  isFullTrustRendererSender,
  type FullTrustRendererSender
} from './renderer-requests/main-renderer-sender-trust'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'
import { consumePendingNativePaste } from '../window/editing/app-menu-paste-request'
import { activityMarkRegistryFor } from '../runtime/client/activity-marks/activity-mark-registry'
import {
  onCommittedStoreTrustedOrcaHooks,
  updateStoreUIWithHookTrust,
  withCommittedStoreTrustedOrcaHooks
} from '../runtime/client/mutate-trusted-orca-hooks'
import type { ActivityMarkPatch } from '../../shared/agent-status/activity-marks/activity-mark-patch'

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

  ipcMain.handle('ui:set', async (event, args: Partial<PersistedUIState>) => {
    // A window a WSL move rewrote under is stale until main reloads it.
    if (!isWslMoveWindowWriteHeld()) {
      const senderWindow = windowOfSender(event.sender)
      if (senderWindow && senderWindow.windowKey !== MAIN_WINDOW_KEY) {
        const { perWindow, shared } = partitionSecondaryUIUpdates(args)
        // Update this window's own chrome before shared updates so any resulting broadcast preserves it.
        if (Object.keys(perWindow).length > 0) {
          if (!windowUIStore.get(senderWindow.windowKey)) {
            windowUIStore.seed(
              senderWindow.windowKey,
              resolveSecondaryBaseChrome(store, store.getUI(), senderWindow.kind)
            )
          }
          windowUIStore.update(senderWindow.windowKey, perWindow)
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
      if (args.trustedOrcaHooks !== undefined) {
        await updateStoreUIWithHookTrust(store, args)
      } else {
        store.updateUI(args)
      }
      if (args.appRailIntroSeen === true) {
        await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
      }
    } else if (args.appRailIntroSeen === true) {
      throw new Error('Cannot record App rail intro while moving workspaces')
    }
  })

  // A delayed VM attachment can complete after another window dismissed a different card.
  ipcMain.handle('ui:addSetupScriptPromptDismissals', (_event, keys: unknown) => {
    if (
      isWslMoveWindowWriteHeld() ||
      !Array.isArray(keys) ||
      !keys.every((key) => typeof key === 'string')
    ) {
      return false
    }
    const saved = store.getUI().setupScriptPromptDismissedRepoIds
    const next = withSetupScriptPromptDismissals(saved, keys)
    if (next !== saved) {
      store.updateUI({ setupScriptPromptDismissedRepoIds: next })
    }
    return true
  })

  // The window's Activity marks go per key, so a paired device's change to another key is never overwritten.
  ipcMain.handle('ui:patchActivityMarks', (_event, patch: ActivityMarkPatch, live?: unknown) => {
    if (!isWslMoveWindowWriteHeld()) {
      const liveKeys =
        Array.isArray(live) && live.every((key) => typeof key === 'string') ? live : undefined
      activityMarkRegistryFor(store).apply(patch, liveKeys)
    }
  })

  ipcMain.handle('ui:recordFeatureInteraction', (_event, id: unknown) => {
    if (!isFeatureInteractionId(id)) {
      throw new Error('invalid_feature_interaction_id')
    }
    return store.recordFeatureInteraction(id)
  })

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
        (action !== 'copy' && action !== 'select-all') ||
        event.sender.isDestroyed() ||
        (!isFullTrustUIRenderer(event.sender) && !senderIs(event.sender, 'dashboard'))
      ) {
        return false
      }
      const window = resolveSenderWindow(event.sender)
      if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
        return false
      }
      if (action === 'copy') {
        window.webContents.copy()
      } else {
        window.webContents.selectAll()
      }
      return true
    } catch {
      return false
    }
  })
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
