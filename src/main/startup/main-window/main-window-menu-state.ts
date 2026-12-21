import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { BotViewTarget } from '../../../shared/window-ownership/bot-view-window'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipSnapshot,
  type WindowWorkspaceRef
} from '../../../shared/window-ownership/window-claims'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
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
  mainWindow,
  type AppWindowEntry
} from '../../window/app-window-registry'
import { sendToFocusedFullWindow, sendToSenderWindow } from '../../window/app-window-routing'
import { getActiveBotViewWindowHost } from '../../window/ownership/bot-view-window-host'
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
  const ownership = state.core.runtime?.windowOwnership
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
      void executeMoveWorkspaceToNewWindowFromMenu({
        ownership,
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
    }
  }
}

export function canMoveFocusedWorkspaceToNewWindow(): boolean {
  const focusedFull = focusedFullWindow()
  return canMoveWorkspaceToNewWindowFromFocused({
    ownership: resolveWindowMenuOwnership(),
    focusedWindowKey: focusedFull?.windowKey ?? null,
    focusedWindowKind: focusedFull?.kind ?? null
  })
}

export function canMoveFocusedTabToNewWindow(): boolean {
  const focusedFull = focusedFullWindow()
  if (!focusedFull || focusedFull.kind === 'bot-view') {
    return false
  }
  const ownership = resolveWindowMenuOwnership()
  return isMoveTabToNewWindowEnabled(
    ownership ? (windowKey) => ownership.tabWindowTabs(windowKey) : undefined,
    focusedFull.windowKey
  )
}

export function canMoveFocusedWindowBackToMain(): boolean {
  const ownership = resolveWindowMenuOwnership()
  const focusedFull = focusedFullWindow()
  return (
    ownership !== undefined &&
    focusedFull !== null &&
    focusedFull.windowKey !== MAIN_WINDOW_KEY &&
    focusedFull.kind !== 'bot-view'
  )
}

type FocusedBotViewMenuAction =
  | { readonly kind: 'target'; readonly target: BotViewTarget }
  | {
      readonly kind: 'remote-folder'
      readonly focusedWindow: AppWindowEntry
      readonly ref: WindowWorkspaceRef
    }

function resolveFocusedBotViewMenuAction(): FocusedBotViewMenuAction | null {
  const host = getActiveBotViewWindowHost()
  const focusedFull = focusedFullWindow()
  if (!host || !focusedFull) {
    return null
  }
  if (focusedFull.kind === 'bot-view') {
    const activeBot = host.getBotViewState(focusedFull.windowKey)?.activeBot ?? null
    return activeBot ? { kind: 'target', target: activeBot } : null
  }
  const ownership = resolveWindowMenuOwnership()
  const active = ownership?.activeWorkspaceOf(focusedFull.windowKey) ?? null
  if (!active) {
    return null
  }
  if (active.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return parseWorkspaceKey(active.workspaceKey)?.type === 'folder'
      ? { kind: 'remote-folder', focusedWindow: focusedFull, ref: active }
      : null
  }
  const bot = state.store
    ?.getBots()
    .find((entry) => folderWorkspaceKey(entry.folderWorkspaceId) === active.workspaceKey)
  if (!bot) {
    return null
  }
  return {
    kind: 'target',
    target: {
      hostId: LOCAL_EXECUTION_HOST_ID,
      botId: bot.id,
      homeWorkspaceKey: active.workspaceKey,
      title: bot.name
    }
  }
}

export function canOpenFocusedBotInNewWindow(): boolean {
  return resolveFocusedBotViewMenuAction() !== null
}

export function buildWindowMenuState(): AppWindowMenuState {
  const ownership = resolveWindowMenuOwnership()
  const canOpenBotInNewWindow = canOpenFocusedBotInNewWindow()
  const canMoveWorkspaceToNewWindow = canMoveFocusedWorkspaceToNewWindow()
  const canMoveBackToMainWindow = canMoveFocusedWindowBackToMain()
  const mainWindowFocused = mainWindow()?.isFocused() === true

  const secondaryWindows: AppWindowMenuItemState[] = []
  const listedKeys = new Set<string>()
  if (ownership) {
    for (const win of ownership.secondaryWindows()) {
      listedKeys.add(win.windowKey)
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
    if (
      (entry.trust !== 'companion' && entry.kind !== 'bot-view') ||
      listedKeys.has(entry.windowKey)
    ) {
      continue
    }
    listedKeys.add(entry.windowKey)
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
    canOpenBotInNewWindow,
    onOpenBotInNewWindow: () => {
      const action = resolveFocusedBotViewMenuAction()
      if (!action) {
        return
      }
      if (action.kind === 'target') {
        getActiveBotViewWindowHost()?.openBotView(action.target)
        return
      }
      if (!action.focusedWindow.window.isDestroyed()) {
        sendToSenderWindow(
          action.focusedWindow.window.webContents,
          'ownership:openRemoteBotInNewWindow',
          action.ref
        )
      }
    },
    canMoveWorkspaceToNewWindow,
    onMoveWorkspaceToNewWindow: () => {
      // Resolve focused window and active workspace at click time so sidebar switches never act on a stale target.
      resolveWindowMenuOwnership()?.moveWorkspaceToNewWindow(focusedFullWindow())
    },
    canMoveTabToNewWindow: canMoveFocusedTabToNewWindow(),
    onMoveTabToNewWindow: () => {
      sendToFocusedFullWindow('ui:moveActiveTabToNewWindow')
    },
    canMoveBackToMainWindow,
    onMoveBackToMainWindow: () => {
      const currentOwnership = resolveWindowMenuOwnership()
      const currentFocused = focusedFullWindow()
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
