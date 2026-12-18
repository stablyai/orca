import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  canMoveWorkspaceToNewWindowFromFocused,
  executeMoveWorkspaceToNewWindowFromMenu,
  resolveLocalBotForWorkspaceRef,
  type AppWindowMenuItemState,
  type AppWindowMenuState
} from '../../menu/app-menu-window'
import { isMoveTabToNewWindowEnabled } from '../../menu/move-tab-menu-enablement'
import { safelyRevealWindow } from '../../window/activation/focus-existing-window'
import { appWindows, focusedFullWindow, mainWindow } from '../../window/app-window-registry'
import { sendToFocusedFullWindow, sendToSenderWindow } from '../../window/app-window-routing'
import { mainProcessState as state } from '../main-process-state'

export function canMoveFocusedWorkspaceToNewWindow(): boolean {
  const focusedFull = focusedFullWindow()
  return canMoveWorkspaceToNewWindowFromFocused({
    ownership: state.core.runtime?.windowOwnership,
    focusedWindowKey: focusedFull?.windowKey ?? null,
    focusedWindowKind: focusedFull?.kind ?? null
  })
}

export function canMoveFocusedTabToNewWindow(): boolean {
  const ownership = state.core.runtime?.windowOwnership
  return isMoveTabToNewWindowEnabled(
    ownership ? (windowKey) => ownership.groups.tabWindowTabs(windowKey) : undefined,
    focusedFullWindow()?.windowKey ?? null
  )
}

export function canMoveFocusedWindowBackToMain(): boolean {
  const ownership = state.core.runtime?.windowOwnership
  const focusedFull = focusedFullWindow()
  return (
    ownership !== undefined && focusedFull !== null && focusedFull.windowKey !== MAIN_WINDOW_KEY
  )
}

export function buildWindowMenuState(): AppWindowMenuState {
  const ownership = state.core.runtime?.windowOwnership
  const canMoveWorkspaceToNewWindow = canMoveFocusedWorkspaceToNewWindow()
  const canMoveBackToMainWindow = canMoveFocusedWindowBackToMain()

  const listResult = ownership?.listWindows()
  const mainEntry = listResult?.windows.find((w) => w.windowKey === MAIN_WINDOW_KEY)
  const mainWindowFocused =
    mainEntry !== undefined ? mainEntry.focused : mainWindow()?.isFocused() === true

  const secondaryWindows: AppWindowMenuItemState[] = []
  if (listResult && ownership) {
    for (const win of listResult.windows) {
      if (win.windowKey === MAIN_WINDOW_KEY || !win.live) {
        continue
      }
      secondaryWindows.push({
        windowKey: win.windowKey,
        label: win.title,
        checked: win.focused,
        onFocus: () => {
          state.core.runtime?.windowOwnership.focusWindow(win.windowKey)
        }
      })
    }
  }
  for (const entry of appWindows()) {
    if (entry.trust !== 'companion') {
      continue
    }
    secondaryWindows.push({
      windowKey: entry.windowKey,
      label: entry.window.getTitle() || entry.kind,
      checked: entry.window.isFocused(),
      onFocus: () => {
        if (!entry.window.isDestroyed()) {
          safelyRevealWindow(entry.window)
        }
      }
    })
  }

  return {
    canMoveWorkspaceToNewWindow,
    onMoveWorkspaceToNewWindow: () => {
      // Resolve focused window and active workspace at click time so sidebar switches never act on a stale target.
      const currentFocused = focusedFullWindow()
      const sendToFocused = (channel: string, payload: unknown): void => {
        if (currentFocused && !currentFocused.window.isDestroyed()) {
          sendToSenderWindow(currentFocused.window.webContents, channel, payload)
        }
      }
      void executeMoveWorkspaceToNewWindowFromMenu({
        ownership: state.core.runtime?.windowOwnership,
        focusedWindowKey: currentFocused?.windowKey ?? null,
        focusedWindowKind: currentFocused?.kind ?? null,
        resolveBotForWorkspace: (ref) =>
          ref.hostId === LOCAL_EXECUTION_HOST_ID
            ? resolveLocalBotForWorkspaceRef(state.store?.getBots(), ref, folderWorkspaceKey)
            : null,
        onRemoteFolderWorkspace: (ref) =>
          sendToFocused('ownership:moveRemoteFolderToNewWindow', ref),
        sendMoveFailed: (notice) => sendToFocused('ownership:moveFailed', notice)
      })
    },
    canMoveTabToNewWindow: canMoveFocusedTabToNewWindow(),
    onMoveTabToNewWindow: () => {
      sendToFocusedFullWindow('ui:moveActiveTabToNewWindow')
    },
    canMoveBackToMainWindow,
    onMoveBackToMainWindow: () => {
      const currentOwnership = state.core.runtime?.windowOwnership
      const currentFocused = focusedFullWindow()
      if (!currentOwnership || !currentFocused || currentFocused.windowKey === MAIN_WINDOW_KEY) {
        return
      }
      void currentOwnership.release(currentFocused.windowKey)
    },
    mainWindowFocused,
    onFocusMainWindow: () => {
      const currentOwnership = state.core.runtime?.windowOwnership
      if (currentOwnership) {
        void currentOwnership.focusWindowOrReopenMain(MAIN_WINDOW_KEY)
        return
      }
      const win = mainWindow()
      if (win && !win.isDestroyed()) {
        safelyRevealWindow(win)
      }
    },
    secondaryWindows
  }
}
