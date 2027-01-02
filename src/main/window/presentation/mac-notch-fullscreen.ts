import { screen, type BrowserWindow, type Display } from 'electron'
import {
  notchCutoutsEqual,
  parseMacDisplayNotchGeometry,
  resolveNotchCutoutForWindow,
  type WindowNotchCutout
} from '#shared/ui-chrome/window-notch-cutout'
import { runMacNotchProbe } from './mac-notch-probe'

const MOVE_RECHECK_DEBOUNCE_MS = 120

type SimpleFullScreenListener = (isFullScreen: boolean) => void

type MacNotchWindow = Pick<
  BrowserWindow,
  | 'isDestroyed'
  | 'isFullScreen'
  | 'isSimpleFullScreen'
  | 'getBounds'
  | 'setBounds'
  | 'setFullScreen'
  | 'setSimpleFullScreen'
> & {
  webContents: Pick<BrowserWindow['webContents'], 'isDestroyed' | 'send'>
  on(event: 'move' | 'enter-full-screen' | 'closed', listener: () => void): unknown
  off(event: 'move' | 'enter-full-screen' | 'closed', listener: () => void): unknown
}

type TrackedNotchWindow = {
  window: MacNotchWindow
  displayId: number | null
  cutout: WindowNotchCutout | null
  moveTimer: ReturnType<typeof setTimeout> | null
  onMove: () => void
  onEnterNativeFullScreen: () => void
  onClosed: () => void
}

const trackedWindows = new Map<MacNotchWindow, TrackedNotchWindow>()
const lifecycleListeners = new WeakMap<MacNotchWindow, Set<SimpleFullScreenListener>>()
const pendingEnterGenerations = new WeakMap<MacNotchWindow, number>()
const pendingEnterWindows = new Set<MacNotchWindow>()

type DisplayNotchQueryResult = {
  revision: number
  signature: string
  cutouts: Map<number, WindowNotchCutout | null> | null
}

type InFlightNotchQuery = {
  revision: number
  signature: string
  promise: Promise<DisplayNotchQueryResult>
}

let cachedDisplaySignature: string | null = null
let cachedCutoutsByDisplay: Map<number, WindowNotchCutout | null> | null = null
let inFlightQuery: InFlightNotchQuery | null = null
let topologyRevision = 0
let settingEpoch = 0
let screenListenersInstalled = false
let settingEnabled = false

type NotchProbeExecutor = () => Promise<string | null>

let notchProbeExecutor: NotchProbeExecutor = runMacNotchProbe

/** Test hook for overriding the macOS NSScreen probe. */
export function setMacNotchProbeExecutorForTests(executor: NotchProbeExecutor | null): void {
  notchProbeExecutor = executor ?? runMacNotchProbe
  invalidateMacNotchCache()
}

function invalidateMacNotchCache(): void {
  topologyRevision += 1
  cachedDisplaySignature = null
  cachedCutoutsByDisplay = null
  inFlightQuery = null
}

function getDisplaySignature(): string {
  try {
    return screen
      .getAllDisplays()
      .map(
        (d) =>
          `${d.id}:${d.bounds.x},${d.bounds.y},${d.bounds.width}x${d.bounds.height}@${d.scaleFactor}`
      )
      .sort()
      .join('|')
  } catch {
    return ''
  }
}

function queryDisplayNotchCutouts(): Promise<DisplayNotchQueryResult> {
  const revision = topologyRevision
  const signature = getDisplaySignature()
  if (
    cachedDisplaySignature !== null &&
    cachedDisplaySignature === signature &&
    cachedCutoutsByDisplay !== null
  ) {
    return Promise.resolve({ revision, signature, cutouts: cachedCutoutsByDisplay })
  }
  if (
    inFlightQuery &&
    inFlightQuery.revision === revision &&
    inFlightQuery.signature === signature
  ) {
    return inFlightQuery.promise
  }
  const entry: InFlightNotchQuery = {
    revision,
    signature,
    promise: Promise.resolve({ revision, signature, cutouts: null })
  }
  entry.promise = (async (): Promise<DisplayNotchQueryResult> => {
    const raw = await notchProbeExecutor()
    const parsed = raw ? parseMacDisplayNotchGeometry(raw) : null
    if (parsed && revision === topologyRevision && getDisplaySignature() === signature) {
      cachedDisplaySignature = signature
      cachedCutoutsByDisplay = parsed
    }
    return { revision, signature, cutouts: parsed }
  })().finally(() => {
    if (inFlightQuery === entry) {
      inFlightQuery = null
    }
  })
  inFlightQuery = entry
  return entry.promise
}

function readWindowDisplay(window: MacNotchWindow): Display | null {
  try {
    return screen.getDisplayMatching(window.getBounds())
  } catch {
    return null
  }
}

function sendToWindow(window: MacNotchWindow, channel: string, payload: unknown): void {
  if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
    window.webContents.send(channel, payload)
  }
}

function emitSimpleFullScreenChanged(window: MacNotchWindow, active: boolean): void {
  const listeners = lifecycleListeners.get(window)
  if (!listeners) {
    return
  }
  for (const listener of Array.from(listeners)) {
    listener(active)
  }
}

export function onWindowSimpleFullScreenChanged(
  window: MacNotchWindow,
  listener: SimpleFullScreenListener
): () => void {
  let listeners = lifecycleListeners.get(window)
  if (!listeners) {
    listeners = new Set()
    lifecycleListeners.set(window, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners?.delete(listener)
    if (listeners && listeners.size === 0) {
      lifecycleListeners.delete(window)
    }
  }
}

export function isMacSimpleFullScreen(window: MacNotchWindow): boolean {
  if (process.platform !== 'darwin' || window.isDestroyed()) {
    return false
  }
  try {
    return typeof window.isSimpleFullScreen === 'function' && window.isSimpleFullScreen() === true
  } catch {
    return false
  }
}

export function isWindowInAnyFullScreen(window: MacNotchWindow): boolean {
  if (window.isDestroyed()) {
    return false
  }
  return window.isFullScreen() || isMacSimpleFullScreen(window)
}

export function getWindowNotchCutout(window: MacNotchWindow): WindowNotchCutout | null {
  return trackedWindows.get(window)?.cutout ?? null
}

function setWindowNotchCutout(window: MacNotchWindow, cutout: WindowNotchCutout | null): void {
  const tracked = trackedWindows.get(window)
  if (tracked) {
    if (notchCutoutsEqual(tracked.cutout, cutout)) {
      return
    }
    tracked.cutout = cutout
  }
  sendToWindow(window, 'window:notch-cutout-changed', cutout)
}

function fallbackToNativeFullScreen(window: MacNotchWindow, reason: string): 'fallback-native' {
  console.warn('[window] Falling back to native macOS fullscreen:', reason)
  const wasTracked = trackedWindows.has(window)
  untrackWindow(window)
  sendToWindow(window, 'window:notch-cutout-changed', null)
  if (!window.isDestroyed()) {
    if (isMacSimpleFullScreen(window)) {
      try {
        window.setSimpleFullScreen(false)
      } catch {
        // Proceed to native fullscreen even if exiting simple mode throws.
      }
      if (wasTracked) {
        sendToWindow(window, 'window:fullscreen-changed', false)
        emitSimpleFullScreenChanged(window, false)
      }
    }
    if (!window.isFullScreen()) {
      window.setFullScreen(true)
    }
  }
  return 'fallback-native'
}

function syncScreenListeners(): void {
  if (trackedWindows.size > 0 && !screenListenersInstalled) {
    screenListenersInstalled = true
    screen.on('display-metrics-changed', handleDisplayTopologyChange)
    screen.on('display-added', handleDisplayTopologyChange)
    screen.on('display-removed', handleDisplayTopologyChange)
  } else if (trackedWindows.size === 0 && screenListenersInstalled) {
    screenListenersInstalled = false
    screen.removeListener('display-metrics-changed', handleDisplayTopologyChange)
    screen.removeListener('display-added', handleDisplayTopologyChange)
    screen.removeListener('display-removed', handleDisplayTopologyChange)
  }
}

function untrackWindow(window: MacNotchWindow): void {
  const tracked = trackedWindows.get(window)
  if (!tracked) {
    return
  }
  trackedWindows.delete(window)
  if (tracked.moveTimer) {
    clearTimeout(tracked.moveTimer)
    tracked.moveTimer = null
  }
  if (!window.isDestroyed()) {
    window.off('move', tracked.onMove)
    window.off('enter-full-screen', tracked.onEnterNativeFullScreen)
    window.off('closed', tracked.onClosed)
  }
  syncScreenListeners()
}

function boundsEqual(a: Electron.Rectangle, b: Electron.Rectangle): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

async function refreshTrackedWindow(
  window: MacNotchWindow,
  forceFitBounds: boolean,
  probe?: Promise<DisplayNotchQueryResult>
): Promise<void> {
  const tracked = trackedWindows.get(window)
  if (!tracked || window.isDestroyed()) {
    untrackWindow(window)
    return
  }
  if (!isMacSimpleFullScreen(window)) {
    untrackWindow(window)
    sendToWindow(window, 'window:notch-cutout-changed', null)
    return
  }
  const result = await (probe ?? queryDisplayNotchCutouts())
  // Ignore superseded probes so an older topology snapshot cannot override a newer one or trigger fallback.
  if (
    result.revision !== topologyRevision ||
    result.signature !== getDisplaySignature() ||
    !trackedWindows.has(window) ||
    window.isDestroyed() ||
    !isMacSimpleFullScreen(window)
  ) {
    return
  }
  const display = readWindowDisplay(window)
  if (!result.cutouts || !display || !result.cutouts.has(display.id)) {
    fallbackToNativeFullScreen(window, 'display notch geometry unavailable after display change')
    return
  }
  const currentBounds = window.getBounds()
  const targetBounds =
    !boundsEqual(currentBounds, display.bounds) && forceFitBounds ? display.bounds : currentBounds
  if (targetBounds !== currentBounds) {
    window.setBounds(targetBounds)
  }
  const cutout = resolveNotchCutoutForWindow(
    display.bounds,
    targetBounds,
    result.cutouts.get(display.id) ?? null
  )
  tracked.displayId = display.id
  setWindowNotchCutout(window, cutout)
}

function handleDisplayTopologyChange(): void {
  invalidateMacNotchCache()
  if (trackedWindows.size === 0) {
    return
  }
  const probe = queryDisplayNotchCutouts()
  for (const window of Array.from(trackedWindows.keys())) {
    void refreshTrackedWindow(window, true, probe)
  }
}

function trackWindow(
  window: MacNotchWindow,
  displayId: number,
  cutout: WindowNotchCutout | null
): void {
  untrackWindow(window)
  const tracked: TrackedNotchWindow = {
    window,
    displayId,
    cutout,
    moveTimer: null,
    onMove: () => {
      if (tracked.moveTimer) {
        clearTimeout(tracked.moveTimer)
      }
      tracked.moveTimer = setTimeout(() => {
        tracked.moveTimer = null
        if (!trackedWindows.has(window) || window.isDestroyed() || !isMacSimpleFullScreen(window)) {
          return
        }
        const display = readWindowDisplay(window)
        if (display && display.id !== tracked.displayId) {
          void refreshTrackedWindow(window, false)
        }
      }, MOVE_RECHECK_DEBOUNCE_MS)
      tracked.moveTimer.unref?.()
    },
    onEnterNativeFullScreen: () => {
      untrackWindow(window)
      sendToWindow(window, 'window:notch-cutout-changed', null)
    },
    onClosed: () => {
      untrackWindow(window)
    }
  }
  trackedWindows.set(window, tracked)
  window.on('move', tracked.onMove)
  window.on('enter-full-screen', tracked.onEnterNativeFullScreen)
  window.on('closed', tracked.onClosed)
  syncScreenListeners()
}

function cancelPendingEnter(window: MacNotchWindow): void {
  pendingEnterGenerations.set(window, (pendingEnterGenerations.get(window) ?? 0) + 1)
  pendingEnterWindows.delete(window)
}

export function setMacNotchFullScreenEnabled(enabled: boolean): void {
  settingEnabled = enabled
  if (!enabled) {
    settingEpoch += 1
    for (const window of Array.from(pendingEnterWindows)) {
      cancelPendingEnter(window)
    }
    for (const window of Array.from(trackedWindows.keys())) {
      exitMacNotchFullScreen(window)
    }
  }
}

export async function enterMacNotchFullScreen(
  window: MacNotchWindow
): Promise<'simple' | 'fallback-native' | 'skipped'> {
  if (process.platform !== 'darwin' || window.isDestroyed() || window.isFullScreen()) {
    return 'skipped'
  }
  if (isMacSimpleFullScreen(window)) {
    await refreshTrackedWindow(window, false)
    return 'simple'
  }
  const generation = (pendingEnterGenerations.get(window) ?? 0) + 1
  const entrySettingEpoch = settingEpoch
  pendingEnterGenerations.set(window, generation)
  pendingEnterWindows.add(window)

  const isStillCurrent = (): boolean =>
    pendingEnterGenerations.get(window) === generation &&
    entrySettingEpoch === settingEpoch &&
    !window.isDestroyed() &&
    !window.isFullScreen() &&
    settingEnabled

  try {
    let result = await queryDisplayNotchCutouts()
    if (!isStillCurrent()) {
      return 'skipped'
    }
    if (result.revision !== topologyRevision || result.signature !== getDisplaySignature()) {
      result = await queryDisplayNotchCutouts()
      if (!isStillCurrent()) {
        return 'skipped'
      }
      if (result.revision !== topologyRevision || result.signature !== getDisplaySignature()) {
        return fallbackToNativeFullScreen(window, 'display topology changed during entry')
      }
    }

    const display = readWindowDisplay(window)
    if (!result.cutouts || !display || !result.cutouts.has(display.id)) {
      return fallbackToNativeFullScreen(window, 'display notch geometry unavailable')
    }

    const cutout = resolveNotchCutoutForWindow(
      display.bounds,
      display.bounds,
      result.cutouts.get(display.id) ?? null
    )
    // Queue cutout before requesting simple fullscreen (async IPC does not guarantee paint before resize).
    sendToWindow(window, 'window:notch-cutout-changed', cutout)

    try {
      window.setSimpleFullScreen(true)
    } catch (error) {
      return fallbackToNativeFullScreen(
        window,
        error instanceof Error ? error.message : 'setSimpleFullScreen threw'
      )
    }

    if (!isMacSimpleFullScreen(window)) {
      return fallbackToNativeFullScreen(window, 'setSimpleFullScreen did not enter fullscreen')
    }

    // Re-project against live bounds in case AppKit placed the window on an unexpected display rect.
    const liveDisplay = readWindowDisplay(window) ?? display
    const liveCutout = resolveNotchCutoutForWindow(
      liveDisplay.bounds,
      window.getBounds(),
      result.cutouts.get(liveDisplay.id) ?? null
    )
    trackWindow(window, liveDisplay.id, liveCutout)
    if (!notchCutoutsEqual(cutout, liveCutout)) {
      sendToWindow(window, 'window:notch-cutout-changed', liveCutout)
    }
    sendToWindow(window, 'window:fullscreen-changed', true)
    emitSimpleFullScreenChanged(window, true)
    return 'simple'
  } finally {
    if (pendingEnterGenerations.get(window) === generation) {
      pendingEnterWindows.delete(window)
    }
  }
}

export function exitMacNotchFullScreen(window: MacNotchWindow): void {
  cancelPendingEnter(window)
  const wasTracked = trackedWindows.has(window)
  const wasSimple = isMacSimpleFullScreen(window)
  untrackWindow(window)
  if (wasSimple && !window.isDestroyed()) {
    try {
      window.setSimpleFullScreen(false)
    } catch (error) {
      console.warn('[window] Failed to exit simple fullscreen cleanly:', error)
    }
  }
  if (wasTracked || wasSimple) {
    sendToWindow(window, 'window:notch-cutout-changed', null)
    sendToWindow(window, 'window:fullscreen-changed', false)
    emitSimpleFullScreenChanged(window, false)
  }
}

export function toggleWindowFullScreen(window: MacNotchWindow, notchEnabled: boolean): void {
  if (window.isDestroyed()) {
    return
  }
  if (pendingEnterWindows.has(window)) {
    cancelPendingEnter(window)
    return
  }
  if (isMacSimpleFullScreen(window)) {
    exitMacNotchFullScreen(window)
    return
  }
  if (window.isFullScreen()) {
    window.setFullScreen(false)
    return
  }
  if (process.platform === 'darwin' && notchEnabled) {
    settingEnabled = true
    void enterMacNotchFullScreen(window)
    return
  }
  window.setFullScreen(true)
}
