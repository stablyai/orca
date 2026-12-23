import {
  BackendWindowMoveWorkspaceResultSchema,
  type BackendWindowHostCoreCall
} from '../../../shared/backend/backend-window-host-contract'
import {
  MAIN_WINDOW_KEY,
  decodeWindowOwnershipPayload,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WindowOwnershipSnapshotReader } from '../../../shared/window-ownership/window-ownership-snapshot-reader'
import { scheduleRebuildAppMenu } from '../../menu/app-menu-rebuild-scheduler'
import { runFocusWindowOrReopenMain } from '../../runtime/window-ownership/window-ownership-reopen'
import {
  setWindowMenuOwnershipSource,
  type WindowMenuOwnership,
  type WindowMenuSecondaryRow
} from '../../startup/main-window/main-window-menu-state'
import { appWindowByKey, isAppWindowRendererCrashed } from '../app-window-registry'
import { sendToSenderWindow } from '../app-window-routing'
import { appWindowList } from '../window-list/app-window-list-coordinator'
import { installWindowTitleCoordinator } from '../window-title-status'
import type { DesktopWindowHost } from './desktop-window-host'

export type BackendWindowMenuSourceDeps = {
  readonly reader: WindowOwnershipSnapshotReader
  readonly host: DesktopWindowHost
  readonly invoke: (call: BackendWindowHostCoreCall) => Promise<unknown>
}

export type BackendWindowMenuSource = {
  applyTitles(
    nextTitles: Readonly<Record<string, string>>,
    nextNeedsYou: readonly { readonly key: string; readonly ws: WorkspaceIdentity }[]
  ): void
  clear(): void
  dispose(): void
}

/** Owns main-side backend-mode OS window titles and the Window menu ownership source. */
export function createBackendWindowMenuSource(
  deps: BackendWindowMenuSourceDeps
): BackendWindowMenuSource {
  const { reader, host, invoke } = deps
  const titles = new Map<string, string>()
  const trackedNeedsYouKeys = new Set<string>()
  let disposed = false

  const titleCore = installWindowTitleCoordinator({
    describeWindowTitle: (windowKey) => titles.get(windowKey) ?? windowKey,
    describeAllWindowTitles: () => titles
  })
  const { coordinator } = titleCore

  const menuOwnership: WindowMenuOwnership = {
    activeWorkspaceOf: (windowKey) =>
      decodeWindowOwnershipPayload(appWindowList.getWindowPayload(windowKey))?.view
        .activeWorkspace ?? null,
    claimsSnapshot: () => reader.claimsSnapshot(),
    tabWindowTabs: (windowKey) => {
      const split = reader.claimsSnapshot().splitByWorkspace
      if (!split) {
        return undefined
      }
      for (const entries of Object.values(split)) {
        const match = entries.find((entry) => entry.windowKey === windowKey)
        if (match) {
          return { tabIds: match.tabIds }
        }
      }
      return undefined
    },
    secondaryWindows: () => {
      const rows: WindowMenuSecondaryRow[] = []
      for (const entry of reader.claimsSnapshot().claims) {
        if (entry.windowKey === MAIN_WINDOW_KEY || entry.claims.length === 0) {
          continue
        }
        const appEntry = appWindowByKey(entry.windowKey)
        if (!appEntry || appEntry.trust !== 'full' || isAppWindowRendererCrashed(appEntry)) {
          continue
        }
        rows.push({
          windowKey: entry.windowKey,
          title: titles.get(entry.windowKey) ?? entry.windowKey,
          focused: appEntry.window.isFocused()
        })
      }
      return rows
    },
    focusWindow: (windowKey) => {
      host.windows.focusWindow(windowKey, 'focus')
    },
    focusMainWindow: () => {
      void runFocusWindowOrReopenMain({ windows: host.windows }, MAIN_WINDOW_KEY)
    },
    release: (windowKey) => {
      if (!disposed) {
        void invoke({ call: 'release', args: { windowKey } }).catch(() => {})
      }
    },
    moveWorkspaceToNewWindow: (focused) => {
      if (disposed || !focused) {
        return
      }
      void invoke({
        call: 'moveWorkspace',
        args: { windowKey: focused.windowKey, kind: focused.kind }
      })
        .then((raw) => {
          if (disposed || focused.window.isDestroyed()) {
            return
          }
          const parsed = BackendWindowMoveWorkspaceResultSchema.safeParse(raw)
          if (parsed.success && parsed.data?.remoteFolder) {
            sendToSenderWindow(
              focused.window.webContents,
              'ownership:moveRemoteFolderToNewWindow',
              parsed.data.remoteFolder
            )
          }
        })
        .catch(() => {})
    }
  }

  const unregisterMenuSource = setWindowMenuOwnershipSource(menuOwnership)
  scheduleRebuildAppMenu()

  return {
    applyTitles(nextTitles, nextNeedsYou): void {
      if (disposed) {
        return
      }
      titles.clear()
      for (const [key, value] of Object.entries(nextTitles)) {
        titles.set(key, value)
      }
      const nextKeys = new Set<string>()
      for (const { key, ws } of nextNeedsYou) {
        nextKeys.add(key)
        coordinator.recordPaneStatus(key, ws, 'attention', { secondaryOnly: true })
      }
      for (const prevKey of trackedNeedsYouKeys) {
        if (!nextKeys.has(prevKey)) {
          coordinator.clearPaneStatus(prevKey)
        }
      }
      trackedNeedsYouKeys.clear()
      for (const key of nextKeys) {
        trackedNeedsYouKeys.add(key)
      }
      coordinator.invalidateBaseTitles()
      scheduleRebuildAppMenu()
    },
    clear(): void {
      if (disposed || (titles.size === 0 && trackedNeedsYouKeys.size === 0)) {
        return
      }
      titles.clear()
      for (const key of trackedNeedsYouKeys) {
        coordinator.clearPaneStatus(key)
      }
      trackedNeedsYouKeys.clear()
      coordinator.invalidateBaseTitles()
      scheduleRebuildAppMenu()
    },
    dispose(): void {
      if (disposed) {
        return
      }
      disposed = true
      unregisterMenuSource()
      titles.clear()
      trackedNeedsYouKeys.clear()
      titleCore.dispose()
    }
  }
}
