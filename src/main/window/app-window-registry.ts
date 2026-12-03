import { randomUUID } from 'node:crypto'
import { BrowserWindow, type WebContents } from 'electron'

export type AppWindowKind = 'main' | 'workspace' | 'project' | 'tab' | 'dashboard' | 'space'

// Full windows run the whole app renderer; companion windows get only their kind's channel allowlist.
export type AppWindowTrust = 'full' | 'companion'

// 'window-list': the shared window list restores it; 'own': its module keeps its bounds; 'none': not restored.
export type AppWindowRestore = 'window-list' | 'own' | 'none'

export type AppWindowEntry = {
  readonly windowKey: string
  readonly kind: AppWindowKind
  readonly trust: AppWindowTrust
  readonly restore: AppWindowRestore
  readonly webContentsId: number
  readonly window: BrowserWindow
}

const TRUST_BY_KIND: Record<AppWindowKind, AppWindowTrust> = {
  main: 'full',
  workspace: 'full',
  project: 'full',
  tab: 'full',
  dashboard: 'companion',
  space: 'companion'
}

export function appWindowTrust(kind: AppWindowKind): AppWindowTrust {
  return TRUST_BY_KIND[kind]
}

// Singletons key by kind so the key stays stable across launches without persistence.
const SINGLETON_KINDS: ReadonlySet<AppWindowKind> = new Set(['main', 'dashboard', 'space'])

export function isSingletonAppWindowKind(kind: AppWindowKind): boolean {
  return SINGLETON_KINDS.has(kind)
}

const entriesByWebContentsId = new Map<number, AppWindowEntry>()

export function registerAppWindow(
  window: BrowserWindow,
  options: { kind: AppWindowKind; restore: AppWindowRestore; windowKey?: string }
): AppWindowEntry {
  const { kind } = options
  const contents = window.webContents
  const entry: AppWindowEntry = {
    windowKey: options.windowKey ?? (isSingletonAppWindowKind(kind) ? kind : randomUUID()),
    kind,
    trust: appWindowTrust(kind),
    restore: options.restore,
    webContentsId: contents.id,
    window
  }
  entriesByWebContentsId.set(entry.webContentsId, entry)
  // A crashed renderer reloads into the same WebContents, so only teardown unregisters.
  const unregister = (): void => {
    if (entriesByWebContentsId.get(entry.webContentsId) === entry) {
      entriesByWebContentsId.delete(entry.webContentsId)
    }
  }
  window.once('closed', unregister)
  contents.once('destroyed', unregister)
  return entry
}

function isLive(entry: AppWindowEntry): boolean {
  return !entry.window.isDestroyed() && !entry.window.webContents.isDestroyed()
}

export function appWindowsOfKind(kind: AppWindowKind): AppWindowEntry[] {
  const entries: AppWindowEntry[] = []
  for (const entry of entriesByWebContentsId.values()) {
    if (entry.kind === kind && isLive(entry)) {
      entries.push(entry)
    }
  }
  return entries
}

/** The live window of a singleton kind; the newest wins while a replaced one is still closing. */
export function appWindowOfKind(kind: AppWindowKind): BrowserWindow | null {
  return appWindowsOfKind(kind).at(-1)?.window ?? null
}

export function mainWindow(): BrowserWindow | null {
  return appWindowOfKind('main')
}

export function windowOfSender(
  sender: Pick<WebContents, 'id' | 'isDestroyed'>
): AppWindowEntry | null {
  if (sender.isDestroyed()) {
    return null
  }
  const entry = entriesByWebContentsId.get(sender.id)
  return entry && isLive(entry) ? entry : null
}

export function senderIs(
  sender: Pick<WebContents, 'id' | 'isDestroyed'>,
  kind: AppWindowKind
): boolean {
  return windowOfSender(sender)?.kind === kind
}

export function focusedWindow(): AppWindowEntry | null {
  const focused = BrowserWindow.getFocusedWindow()
  return focused && !focused.isDestroyed() ? windowOfSender(focused.webContents) : null
}

export function hasFullTrustWindow(): boolean {
  for (const entry of entriesByWebContentsId.values()) {
    if (entry.trust === 'full' && isLive(entry)) {
      return true
    }
  }
  return false
}

export function resetAppWindowRegistryForTests(): void {
  entriesByWebContentsId.clear()
}
