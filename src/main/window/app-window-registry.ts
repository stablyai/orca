import { randomUUID } from 'node:crypto'
import { BrowserWindow, type WebContents } from 'electron'

export type FullAppWindowKind = 'main' | 'project' | 'workspace' | 'tab'
export type CompanionAppWindowKind = 'dashboard' | 'space'
export type AppWindowKind = FullAppWindowKind | CompanionAppWindowKind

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

export type AppWindowsChangedEvent = {
  readonly type: 'registered' | 'unregistered'
  readonly entry: AppWindowEntry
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

export function isFullAppWindowKind(kind: unknown): kind is FullAppWindowKind {
  return kind === 'main' || kind === 'project' || kind === 'workspace' || kind === 'tab'
}

// Singletons key by kind so the key stays stable across launches without persistence.
const SINGLETON_KINDS: ReadonlySet<AppWindowKind> = new Set(['main', 'dashboard', 'space'])

export function isSingletonAppWindowKind(kind: AppWindowKind): boolean {
  return SINGLETON_KINDS.has(kind)
}

const entriesByWebContentsId = new Map<number, AppWindowEntry>()
const changeListeners = new Set<(event: AppWindowsChangedEvent) => void>()

function emitWindowsChanged(event: AppWindowsChangedEvent): void {
  for (const listener of Array.from(changeListeners)) {
    try {
      listener(event)
    } catch (error) {
      console.warn('[window-registry] App window change listener failed:', error)
    }
  }
}

export function onAppWindowsChanged(listener: (event: AppWindowsChangedEvent) => void): () => void {
  changeListeners.add(listener)
  return () => {
    changeListeners.delete(listener)
  }
}

/** Reject empty or colliding live window keys before constructing a BrowserWindow. */
export function assertAppWindowKeyAvailable(kind: AppWindowKind, windowKey: string): void {
  if (windowKey.trim().length === 0) {
    throw new Error('App window key must be non-empty')
  }
  const existingWithKey = appWindowByKey(windowKey)
  if (existingWithKey && !(isSingletonAppWindowKind(kind) && existingWithKey.kind === kind)) {
    throw new Error(`App window key "${windowKey}" is already registered`)
  }
}

export function registerAppWindow(
  window: BrowserWindow,
  options: { kind: AppWindowKind; restore: AppWindowRestore; windowKey?: string }
): AppWindowEntry {
  const { kind } = options
  const contents = window.webContents
  const windowKey = options.windowKey ?? (isSingletonAppWindowKind(kind) ? kind : randomUUID())
  assertAppWindowKeyAvailable(kind, windowKey)
  const entry: AppWindowEntry = {
    windowKey,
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
      emitWindowsChanged({ type: 'unregistered', entry })
    }
  }
  window.once('closed', unregister)
  contents.once('destroyed', unregister)
  emitWindowsChanged({ type: 'registered', entry })
  return entry
}

function isLive(entry: AppWindowEntry): boolean {
  return !entry.window.isDestroyed() && !entry.window.webContents.isDestroyed()
}

export function appWindows(): AppWindowEntry[] {
  const entries: AppWindowEntry[] = []
  for (const entry of entriesByWebContentsId.values()) {
    if (isLive(entry)) {
      entries.push(entry)
    }
  }
  return entries
}

export function appWindowByKey(windowKey: string): AppWindowEntry | null {
  let matched: AppWindowEntry | null = null
  for (const entry of entriesByWebContentsId.values()) {
    if (entry.windowKey === windowKey && isLive(entry)) {
      matched = entry
    }
  }
  return matched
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
  changeListeners.clear()
}
