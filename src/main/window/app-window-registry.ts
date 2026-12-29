import { randomUUID } from 'node:crypto'
import { BrowserWindow, type WebContents } from 'electron'

export type FullAppWindowKind = 'main' | 'project' | 'bot' | 'workspace' | 'tab'
export type CompanionAppWindowKind = 'dashboard' | 'space'
export type AppWindowKind = FullAppWindowKind | 'activity' | CompanionAppWindowKind

export type SingletonAppWindowKind = 'main' | 'activity' | 'dashboard' | 'space'

// Full windows run the whole app renderer; activity runs it but owns nothing; companion windows get only their kind's channel allowlist.
export type AppWindowTrust = 'full' | 'activity' | 'companion'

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

export type AppWindowsChangeEvent = {
  readonly type: 'registered' | 'unregistered'
  readonly entry: AppWindowEntry
}

const TRUST_BY_KIND: Record<AppWindowKind, AppWindowTrust> = {
  main: 'full',
  workspace: 'full',
  project: 'full',
  bot: 'full',
  tab: 'full',
  activity: 'activity',
  dashboard: 'companion',
  space: 'companion'
}

export function appWindowTrust(kind: AppWindowKind): AppWindowTrust {
  return TRUST_BY_KIND[kind]
}

export function isFullAppWindowKind(kind: unknown): kind is FullAppWindowKind {
  return (
    kind === 'main' ||
    kind === 'project' ||
    kind === 'bot' ||
    kind === 'workspace' ||
    kind === 'tab'
  )
}

// Singletons key by kind so the key stays stable across launches without persistence.
const SINGLETON_KINDS: ReadonlySet<AppWindowKind> = new Set([
  'main',
  'activity',
  'dashboard',
  'space'
])

export function isSingletonAppWindowKind(kind: AppWindowKind): kind is SingletonAppWindowKind {
  return SINGLETON_KINDS.has(kind)
}

const entriesByWebContentsId = new Map<number, AppWindowEntry>()
const entriesByWindowKey = new Map<string, AppWindowEntry>()
const crashedWebContentsIds = new Set<number>()
const focusRankByWebContentsId = new Map<number, number>()
const changeListeners = new Set<(event: AppWindowsChangeEvent) => void>()
let nextFocusRank = 0
let lastFocusedFullWebContentsId: number | null = null

function notifyAppWindowsChanged(event: AppWindowsChangeEvent): void {
  for (const listener of changeListeners) {
    try {
      listener(event)
    } catch (error) {
      console.warn('[windows] app window change listener failed:', error)
    }
  }
}

export function onAppWindowsChanged(listener: (event: AppWindowsChangeEvent) => void): () => void {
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
  entriesByWindowKey.set(entry.windowKey, entry)

  const onFocus = (): void => {
    if (entriesByWebContentsId.get(entry.webContentsId) === entry) {
      focusRankByWebContentsId.set(entry.webContentsId, ++nextFocusRank)
      if (entry.trust === 'full') {
        lastFocusedFullWebContentsId = entry.webContentsId
      }
    }
  }
  if (typeof window.isFocused === 'function' && window.isFocused()) {
    focusRankByWebContentsId.set(entry.webContentsId, ++nextFocusRank)
    if (entry.trust === 'full') {
      lastFocusedFullWebContentsId = entry.webContentsId
    }
  }
  if (typeof window.on === 'function') {
    window.on('focus', onFocus)
  }

  const onRendererGone = (): void => {
    if (entriesByWebContentsId.get(entry.webContentsId) === entry) {
      crashedWebContentsIds.add(entry.webContentsId)
    }
  }
  const onRendererLoaded = (): void => {
    crashedWebContentsIds.delete(entry.webContentsId)
  }
  if (typeof contents.on === 'function') {
    contents.on('render-process-gone', onRendererGone)
    contents.on('did-finish-load', onRendererLoaded)
  }

  let unregistered = false
  // A crashed renderer reloads into the same WebContents, so only teardown unregisters.
  const unregister = (): void => {
    if (unregistered) {
      return
    }
    unregistered = true
    if (typeof contents.off === 'function') {
      contents.off('render-process-gone', onRendererGone)
      contents.off('did-finish-load', onRendererLoaded)
    }
    crashedWebContentsIds.delete(entry.webContentsId)
    focusRankByWebContentsId.delete(entry.webContentsId)
    if (typeof window.off === 'function') {
      window.off('focus', onFocus)
    }
    if (lastFocusedFullWebContentsId === entry.webContentsId) {
      lastFocusedFullWebContentsId = null
    }
    if (entriesByWebContentsId.get(entry.webContentsId) === entry) {
      entriesByWebContentsId.delete(entry.webContentsId)
    }
    if (entriesByWindowKey.get(entry.windowKey) === entry) {
      entriesByWindowKey.delete(entry.windowKey)
      for (const remaining of entriesByWebContentsId.values()) {
        if (remaining.windowKey === entry.windowKey && isLive(remaining)) {
          entriesByWindowKey.set(entry.windowKey, remaining)
        }
      }
    }
    notifyAppWindowsChanged({ type: 'unregistered', entry })
  }
  window.once('closed', unregister)
  contents.once('destroyed', unregister)
  notifyAppWindowsChanged({ type: 'registered', entry })
  return entry
}

function isLive(entry: AppWindowEntry): boolean {
  return !entry.window.isDestroyed() && !entry.window.webContents.isDestroyed()
}

export function isAppWindowRendererCrashed(entry: AppWindowEntry): boolean {
  const contents = entry.window.webContents
  return (
    crashedWebContentsIds.has(entry.webContentsId) ||
    (typeof contents.isCrashed === 'function' && contents.isCrashed())
  )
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

export function fullAppWindows(): AppWindowEntry[] {
  const entries: AppWindowEntry[] = []
  for (const entry of entriesByWebContentsId.values()) {
    if (entry.trust === 'full' && isLive(entry)) {
      entries.push(entry)
    }
  }
  return entries
}

export function fullAndActivityWindows(): AppWindowEntry[] {
  const entries: AppWindowEntry[] = []
  for (const entry of entriesByWebContentsId.values()) {
    if ((entry.trust === 'full' || entry.trust === 'activity') && isLive(entry)) {
      entries.push(entry)
    }
  }
  return entries
}

export function appWindowByKey(windowKey: string): AppWindowEntry | null {
  const entry = entriesByWindowKey.get(windowKey)
  return entry && isLive(entry) ? entry : null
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
export function appWindowOfKind(kind: SingletonAppWindowKind): BrowserWindow | null {
  return appWindowsOfKind(kind).at(-1)?.window ?? null
}

export function mainWindow(): BrowserWindow | null {
  return appWindowOfKind('main')
}

export function mainWindowWebContents(): WebContents | null {
  return mainWindow()?.webContents ?? null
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

export function isFullTrustWindowSender(sender: Pick<WebContents, 'id' | 'isDestroyed'>): boolean {
  return windowOfSender(sender)?.trust === 'full'
}

export function focusedWindow(): AppWindowEntry | null {
  const focused = BrowserWindow.getFocusedWindow()
  return focused && !focused.isDestroyed() ? windowOfSender(focused.webContents) : null
}

/** Focused full window, else most-recently-focused full window, else main, else any live full window. */
export function focusedFullWindow(): AppWindowEntry | null {
  const focused = focusedWindow()
  if (focused?.trust === 'full') {
    return focused
  }
  if (lastFocusedFullWebContentsId !== null) {
    const lastFocused = entriesByWebContentsId.get(lastFocusedFullWebContentsId)
    if (lastFocused && lastFocused.trust === 'full' && isLive(lastFocused)) {
      return lastFocused
    }
  }
  return appWindowsOfKind('main').at(-1) ?? fullAppWindows().at(-1) ?? null
}

export function hasFullTrustWindow(): boolean {
  for (const entry of entriesByWebContentsId.values()) {
    if (entry.trust === 'full' && isLive(entry)) {
      return true
    }
  }
  return false
}

/** True while a full window other than `except` is on screen or minimized, not hidden to the tray. */
export function hasShownFullWindow(except?: AppWindowEntry['window']): boolean {
  return fullAppWindows().some(
    ({ window }) => window !== except && (window.isVisible() || window.isMinimized())
  )
}

/** True while any registered full window is live, or an unregistered fallback window is live. */
export function hasLiveFullWindowOrFallback(
  fallbackWindow: { isDestroyed(): boolean } | null | undefined
): boolean {
  return hasFullTrustWindow() || Boolean(fallbackWindow && !fallbackWindow.isDestroyed())
}

/** Monotonic focus order for overlapping window disambiguation (0 if never focused). */
export function appWindowFocusRank(entry: Pick<AppWindowEntry, 'webContentsId'>): number {
  return focusRankByWebContentsId.get(entry.webContentsId) ?? 0
}

export function resetAppWindowRegistryForTests(): void {
  entriesByWebContentsId.clear()
  entriesByWindowKey.clear()
  crashedWebContentsIds.clear()
  focusRankByWebContentsId.clear()
  changeListeners.clear()
  nextFocusRank = 0
  lastFocusedFullWebContentsId = null
}
