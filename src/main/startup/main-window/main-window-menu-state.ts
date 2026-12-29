import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipSnapshot,
  type WindowWorkspaceRef
} from '../../../shared/window-ownership/window-claims'
import {
  landsOnlyInMain,
  windowReleaseDestinations
} from '../../../shared/window-ownership/window-release-destinations'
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
import {
  appWindows,
  focusedFullWindow,
  focusedWindow,
  mainWindow,
  type AppWindowEntry
} from '../../window/app-window-registry'
import { sendToSenderWindow } from '../../window/app-window-routing'
import { localBotGroupsForOwnership } from '../../runtime/construction/lazy-bot-runtime-hosts'
import { mainProcessState as state } from '../main-process-state'

export type WindowMenuSecondaryRow = {
  readonly windowKey: string
  readonly title: string
  readonly focused: boolean
}

export type WindowMenuOwnership = {
  activeWorkspaceOf(windowKey: string): WindowWorkspaceRef | null
  claimsSnapshot(): WindowOwnershipSnapshot
  tabWindowTabs(windowKey: string): { readonly tabIds: readonly string[] } | undefined
  secondaryWindows(): readonly WindowMenuSecondaryRow[]
  focusWindow(windowKey: string): void
  focusMainWindow(): void
  release(windowKey: string): void
  moveWorkspaceToNewWindow(focused: AppWindowEntry | null): void
}

let registeredWindowMenuOwnership: WindowMenuOwnership | null = null

export function setWindowMenuOwnershipSource(source: WindowMenuOwnership | null): () => void {
  registeredWindowMenuOwnership = source
  return () => {
    if (source !== null && registeredWindowMenuOwnership === source) {
      registeredWindowMenuOwnership = null
    }
  }
}

function resolveWindowMenuOwnership(): WindowMenuOwnership | undefined {
  if (registeredWindowMenuOwnership) {
    return registeredWindowMenuOwnership
  }
  const ownership = state.core.runtime?.parts.window.windowOwnership
  if (!ownership) {
    return undefined
  }
  return {
    activeWorkspaceOf: (windowKey) => ownership.activeWorkspaceOf(windowKey),
    claimsSnapshot: () => ownership.claimsSnapshot(),
    tabWindowTabs: (windowKey) => ownership.groups.tabWindowTabs(windowKey),
    secondaryWindows: () =>
      ownership
        .listWindows()
        .windows.filter((win) => win.windowKey !== MAIN_WINDOW_KEY && win.live)
        .map((win) => ({ windowKey: win.windowKey, title: win.title, focused: win.focused })),
    focusWindow: (windowKey) => {
      ownership.focusWindow(windowKey)
    },
    focusMainWindow: () => {
      void ownership.focusWindowOrReopenMain(MAIN_WINDOW_KEY)
    },
    release: (windowKey) => {
      void ownership.release(windowKey)
    },
    moveWorkspaceToNewWindow: (currentFocused) => {
      const sendToFocused = (channel: string, payload: unknown): void => {
        if (currentFocused && !currentFocused.window.isDestroyed()) {
          sendToSenderWindow(currentFocused.window.webContents, channel, payload)
        }
      }
      const runtime = state.core.runtime
      void executeMoveWorkspaceToNewWindowFromMenu({
        ownership,
        focusedWindowKey: currentFocused?.windowKey ?? null,
        focusedWindowKind: currentFocused?.kind ?? null,
        resolveBotForWorkspace: (ref) =>
          ref.hostId === LOCAL_EXECUTION_HOST_ID
            ? (resolveLocalBotForWorkspaceRef(state.store?.getBots(), ref, folderWorkspaceKey) ??
              (runtime
                ? resolveLocalBotForWorkspaceRef(
                    localBotGroupsForOwnership(runtime),
                    ref,
                    folderWorkspaceKey
                  )
                : null))
            : null,
        onRemoteFolderWorkspace: (ref) =>
          sendToFocused('ownership:moveRemoteFolderToNewWindow', ref),
        sendMoveFailed: (notice) => sendToFocused('ownership:moveFailed', notice)
      })
    }
  }
}

function menuTargetWindow(): AppWindowEntry | null {
  return focusedWindow()?.trust === 'activity' ? null : focusedFullWindow()
}

export function canMoveFocusedWorkspaceToNewWindow(): boolean {
  const focusedFull = menuTargetWindow()
  return canMoveWorkspaceToNewWindowFromFocused({
    ownership: resolveWindowMenuOwnership(),
    focusedWindowKey: focusedFull?.windowKey ?? null,
    focusedWindowKind: focusedFull?.kind ?? null
  })
}

export function canMoveFocusedTabToNewWindow(): boolean {
  const ownership = resolveWindowMenuOwnership()
  return isMoveTabToNewWindowEnabled(
    ownership ? (windowKey) => ownership.tabWindowTabs(windowKey) : undefined,
    menuTargetWindow()?.windowKey ?? null
  )
}

export function canMoveFocusedWindowBackToMain(): boolean {
  const ownership = resolveWindowMenuOwnership()
  const focusedFull = menuTargetWindow()
  return (
    ownership !== undefined && focusedFull !== null && focusedFull.windowKey !== MAIN_WINDOW_KEY
  )
}

export function focusedWindowMovesBackOnlyToMain(): boolean {
  const ownership = resolveWindowMenuOwnership()
  const focusedKey = menuTargetWindow()?.windowKey
  return (
    !ownership ||
    focusedKey === undefined ||
    landsOnlyInMain(windowReleaseDestinations(focusedKey, ownership.claimsSnapshot()))
  )
}

export function buildWindowMenuState(): AppWindowMenuState {
  const ownership = resolveWindowMenuOwnership()
  const canMoveWorkspaceToNewWindow = canMoveFocusedWorkspaceToNewWindow()
  const canMoveBackToMainWindow = canMoveFocusedWindowBackToMain()
  const mainWindowFocused = mainWindow()?.isFocused() === true

  const secondaryWindows: AppWindowMenuItemState[] = []
  if (ownership) {
    for (const win of ownership.secondaryWindows()) {
      secondaryWindows.push({
        windowKey: win.windowKey,
        label: win.title,
        checked: win.focused,
        onFocus: () => {
          resolveWindowMenuOwnership()?.focusWindow(win.windowKey)
        }
      })
    }
  }
  for (const entry of appWindows()) {
    if (entry.trust === 'full') {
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
      resolveWindowMenuOwnership()?.moveWorkspaceToNewWindow(menuTargetWindow())
    },
    canMoveTabToNewWindow: canMoveFocusedTabToNewWindow(),
    onMoveTabToNewWindow: () => {
      const target = menuTargetWindow()
      if (target) {
        sendToSenderWindow(target.window.webContents, 'ui:moveActiveTabToNewWindow')
      }
    },
    canMoveBackToMainWindow,
    moveBackLandsOnlyInMain: focusedWindowMovesBackOnlyToMain(),
    onMoveBackToMainWindow: () => {
      const currentOwnership = resolveWindowMenuOwnership()
      const currentFocused = menuTargetWindow()
      if (!currentOwnership || !currentFocused || currentFocused.windowKey === MAIN_WINDOW_KEY) {
        return
      }
      currentOwnership.release(currentFocused.windowKey)
    },
    mainWindowFocused,
    onFocusMainWindow: () => {
      const currentOwnership = resolveWindowMenuOwnership()
      if (currentOwnership) {
        currentOwnership.focusMainWindow()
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
