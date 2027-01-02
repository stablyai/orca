import { powerMonitor, type BrowserWindow, type WebContents } from 'electron'
import { BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD } from '#shared/backend/backend-control-lane'
import type {
  BackendWindowTableRow,
  BackendWindowVisibilityState
} from '#shared/backend/backend-window-host-contract'
import { mainI18n, translateMain } from '../../i18n/main-i18n'
import {
  appWindowFocusRank,
  fullAppWindows,
  isAppWindowRendererCrashed,
  onAppWindowsChanged,
  windowOfSender,
  isFullAppWindowKind,
  type AppWindowEntry
} from '../../window/app-window-registry'
import { isMainWindowVisible } from '../../window/visibility/main-window-visibility'
import { appWindowList } from '../../window/window-list/app-window-list-coordinator'
import type { WindowListUIStore } from '../../window/window-list/window-list-metadata'
import { isAnyWindowStatusBarVisible } from '../../window/window-list/window-status-bar-visibility'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

// A new window has no previous URL, so the document reload tracker does not see its first load.
const firstLoads = new WeakSet<WebContents>()

export function windowTableRowOf(
  entry: AppWindowEntry | null,
  isLoading?: (windowId: number) => boolean,
  shown?: boolean,
  focused = false
): BackendWindowTableRow | undefined {
  if (!entry || !isFullAppWindowKind(entry.kind)) {
    return undefined
  }
  const windowId = typeof entry.window.id === 'number' ? entry.window.id : 0
  const destroyed =
    typeof entry.window.isDestroyed === 'function' ? entry.window.isDestroyed() : false
  return {
    windowKey: entry.windowKey,
    kind: entry.kind,
    rendererId: entry.webContentsId,
    windowId,
    crashed: isAppWindowRendererCrashed(entry),
    focusRank: appWindowFocusRank(entry),
    // A minimized window is not visible; both are sent because hide and minimize are different events.
    visible: shown && !destroyed && isMainWindowVisible(entry.window),
    minimized:
      !destroyed &&
      (typeof entry.window.isMinimized === 'function' ? entry.window.isMinimized() : false),
    focused:
      !destroyed &&
      (focused ||
        (typeof entry.window.isFocused === 'function' ? entry.window.isFocused() : false)),
    loading: isLoading?.(windowId) ?? false,
    firstLoad: firstLoads.has(entry.window.webContents)
  }
}

export function worktreeSenderWindow(sender: WebContents) {
  const entry = windowOfSender(sender)
  if (entry?.trust !== 'full' || !isFullAppWindowKind(entry.kind)) {
    throw new Error('Worktree requests require a full window')
  }
  return { kind: entry.kind, windowKey: entry.windowKey }
}

function serializeAndMoreForms(forms: Readonly<Record<string, string>> | undefined): string {
  if (!forms) {
    return ''
  }
  return Object.entries(forms)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\x1f')
}

function buildLocalizedAndMoreForms(): Record<string, string> {
  const sampleCounts = [
    ['one', 1],
    ['few', 2],
    ['many', 5],
    ['other', 10]
  ] as const
  const forms: Record<string, string> = {}
  for (const [category, sample] of sampleCounts) {
    forms[category] = translateMain('sidebar.windowMenu.andMore', 'and {{count}} more', {
      count: sample,
      defaultValue_one: 'and {{count}} more'
    }).replace(String(sample), '{{count}}')
  }
  return forms
}

function serializeVisibilityState(state: BackendWindowVisibilityState): string {
  const rows = state.windows
    .map(
      (r) =>
        `${r.windowKey}\0${r.kind}\0${r.rendererId}\0${r.windowId}\0${+r.crashed}\0${+r.focused}\0${r.focusRank}\0${Number(r.visible)}\0${+(r.minimized ?? false)}\0${+r.loading}\0${+(r.firstLoad ?? false)}`
    )
    .join('|')
  const labels = [
    state.labels?.mainWindow ?? '',
    state.labels?.floatingTerminal ?? '',
    state.labels?.locale ?? '',
    serializeAndMoreForms(state.labels?.andMoreForms)
  ].join('\0')
  const statusBar = state.statusBarVisible
    ? `${+state.statusBarVisible.whenMainVisible}:${+state.statusBarVisible.whenMainHidden}`
    : ''
  return `${+state.live}|${+state.visible}|${+state.focused}|${+state.battery}|${statusBar}|${labels}|${rows}`
}

export function installBackendWorktreeVisibility(
  backend: BackendRuntimeControlClient,
  isLoading?: (windowId: number) => boolean,
  windowUIStore: Pick<WindowListUIStore, 'get' | 'getPayload' | 'onChanged'> = appWindowList.ui
) {
  const shown = new WeakSet<BrowserWindow>()
  const contents = new WeakMap<BrowserWindow, WebContents>()
  let connection: AbortController | null = null
  let lastSerialized: string | null = null
  let publishSeq = 0
  const publish = (focusedWindow: BrowserWindow | null = null, reconnected = false): void => {
    if (!connection) {
      return
    }
    const allFull = fullAppWindows()
    const rows = allFull
      .map((entry) =>
        windowTableRowOf(entry, isLoading, shown.has(entry.window), entry.window === focusedWindow)
      )
      .filter((row): row is BackendWindowTableRow => row !== undefined)
      .sort((a, b) => a.windowKey.localeCompare(b.windowKey))
    let battery = false
    try {
      battery = powerMonitor.isOnBatteryPower()
    } catch {}
    const state: BackendWindowVisibilityState = {
      live: rows.some((row) => !row.crashed),
      visible: rows.some((row) => !row.crashed && row.visible),
      focused: focusedWindow !== null || rows.some((row) => row.focused),
      battery,
      ...(reconnected ? { reconnected: true } : {}),
      labels: {
        mainWindow: translateMain('menu.mainWindow', 'Main Window'),
        floatingTerminal: translateMain('sidebar.windowMenu.floatingTerminal', 'Floating Terminal'),
        locale: mainI18n.language || 'en',
        andMoreForms: buildLocalizedAndMoreForms()
      },
      statusBarVisible: {
        whenMainVisible: isAnyWindowStatusBarVisible(true, {
          fullWindows: () => allFull,
          windowUIStore
        }),
        whenMainHidden: isAnyWindowStatusBarVisible(false, {
          fullWindows: () => allFull,
          windowUIStore
        })
      },
      windows: rows
    }
    const serialized = serializeVisibilityState(state)
    if (!reconnected && serialized === lastSerialized) {
      return
    }
    const seq = ++publishSeq
    const { signal } = connection
    lastSerialized = serialized
    void backend
      .callRuntimeControl(
        BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
        {
          channel: 'window:visibility',
          senderId: 0,
          args: [state]
        },
        undefined,
        { windowVisibility: true, waitSignal: signal }
      )
      .catch(() => {
        if (publishSeq === seq) {
          lastSerialized = null
        } else if (reconnected && !signal.aborted) {
          // A newer state took its place in the queue: say again that this is a new core.
          publish(null, true)
        }
      })
  }
  const refresh = () => publish()
  function reveal(this: BrowserWindow) {
    shown.add(this)
    refresh()
  }
  function focus(this: BrowserWindow) {
    shown.add(this)
    publish(this)
  }
  function loaded(this: WebContents) {
    firstLoads.delete(this)
    refresh()
  }
  function watch(window: BrowserWindow, firstLoad: boolean) {
    window.on('show', reveal)
    window.on('restore', reveal)
    window.on('hide', refresh)
    window.on('minimize', refresh)
    window.on('focus', focus)
    window.on('blur', refresh)
    contents.set(window, window.webContents)
    window.webContents.on('render-process-gone', refresh)
    if (firstLoad) {
      firstLoads.add(window.webContents)
    }
    window.webContents.on('did-finish-load', loaded)
  }
  function unwatch(window: BrowserWindow) {
    window.off('show', reveal)
    window.off('restore', reveal)
    window.off('hide', refresh)
    window.off('minimize', refresh)
    window.off('focus', focus)
    window.off('blur', refresh)
    contents.get(window)?.off('render-process-gone', refresh)
    contents.get(window)?.off('did-finish-load', loaded)
  }
  for (const { window } of fullAppWindows()) {
    watch(window, !window.webContents.getURL() || window.webContents.isLoadingMainFrame())
  }
  const unsubscribe = onAppWindowsChanged(({ type, entry }) => {
    if (entry.trust !== 'full') {
      return
    }
    if (type === 'registered') {
      watch(entry.window, true)
    } else {
      unwatch(entry.window)
    }
    publish()
  })
  const unsubscribeWindowUI = windowUIStore.onChanged(refresh)
  powerMonitor.on('on-battery', refresh)
  powerMonitor.on('on-ac', refresh)
  mainI18n.on('languageChanged', refresh)
  return {
    refresh,
    invalidate: () => {
      lastSerialized = null
    },
    connectionChanged(next: boolean, reconnected = false) {
      if (!next) {
        connection?.abort()
        connection = null
        publishSeq += 1
        lastSerialized = null
        return
      }
      connection ??= new AbortController()
      publish(null, reconnected)
    },
    dispose() {
      connection?.abort()
      connection = null
      lastSerialized = null
      unsubscribe()
      unsubscribeWindowUI()
      powerMonitor.off('on-battery', refresh)
      powerMonitor.off('on-ac', refresh)
      mainI18n.off('languageChanged', refresh)
      for (const { window } of fullAppWindows()) {
        unwatch(window)
      }
    }
  }
}
