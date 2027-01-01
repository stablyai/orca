import { execFile } from 'node:child_process'
import { screen, type BrowserWindow, type Display } from 'electron'
import {
  notchCutoutsEqual,
  parseMacDisplayNotchGeometry,
  resolveNotchCutoutForWindow,
  type WindowNotchCutout
} from '#shared/ui-chrome/window-notch-cutout'

const NOTCH_QUERY_TIMEOUT_MS = 1500
const MOVE_RECHECK_DEBOUNCE_MS = 120

const MAC_NOTCH_JXA_SCRIPT = `
ObjC.import("AppKit");
const ss = $.NSScreen.screens;
const out = [];
for (let i = 0; i < ss.count; i++) {
  const s = ss.objectAtIndex(i);
  const f = s.frame;
  const ins = s.safeAreaInsets;
  const l = s.auxiliaryTopLeftArea;
  const r = s.auxiliaryTopRightArea;
  out.push({
    id: s.deviceDescription.objectForKey("NSScreenNumber").intValue,
    x: f.origin.x,
    w: f.size.width,
    h: f.size.height,
    top: ins.top,
    lx: l.origin.x,
    lw: l.size.width,
    rx: r.origin.x,
    rw: r.size.width
  });
}
JSON.stringify(out);
`.trim()

type SimpleFullScreenListener = (isFullScreen: boolean) => void

type TrackedNotchWindow = {
  window: BrowserWindow
  displayId: number | null
  cutout: WindowNotchCutout | null
  moveTimer: ReturnType<typeof setTimeout> | null
  onMove: () => void
  onEnterNativeFullScreen: () => void
  onClosed: () => void
}

const trackedWindows = new Map<BrowserWindow, TrackedNotchWindow>()
const lifecycleListeners = new WeakMap<BrowserWindow, Set<SimpleFullScreenListener>>()
const pendingEnterGenerations = new WeakMap<BrowserWindow, number>()

let cachedDisplaySignature: string | null = null
let cachedCutoutsByDisplay: Map<number, WindowNotchCutout | null> | null = null
let inFlightQuery: Promise<Map<number, WindowNotchCutout | null> | null> | null = null
let screenListenersInstalled = false
let settingEnabled = false

export type NotchProbeExecutor = () => Promise<string | null>

function defaultNotchProbeExecutor(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', MAC_NOTCH_JXA_SCRIPT],
      { encoding: 'utf8', timeout: NOTCH_QUERY_TIMEOUT_MS },
      (error, stdout) => {
        if (error || typeof stdout !== 'string' || stdout.trim() === '') {
          resolve(null)
          return
        }
        resolve(stdout.trim())
      }
    )
  })
}

let notchProbeExecutor: NotchProbeExecutor = defaultNotchProbeExecutor

/** Test hook for overriding the macOS NSScreen probe. */
export function setMacNotchProbeExecutorForTests(executor: NotchProbeExecutor | null): void {
  notchProbeExecutor = executor ?? defaultNotchProbeExecutor
  invalidateMacNotchCache()
}

export function invalidateMacNotchCache(): void {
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

async function queryDisplayNotchCutouts(
  forceRefresh = false
): Promise<Map<number, WindowNotchCutout | null> | null> {
  const signature = getDisplaySignature()
  if (
    !forceRefresh &&
    cachedDisplaySignature !== null &&
    cachedDisplaySignature === signature &&
    cachedCutoutsByDisplay !== null
  ) {
    return cachedCutoutsByDisplay
  }
  if (!forceRefresh && inFlightQuery) {
    return inFlightQuery
  }
  const request = (async () => {
    const raw = await notchProbeExecutor()
    if (!raw) {
      return null
    }
    const parsed = parseMacDisplayNotchGeometry(raw)
    if (!parsed) {
      return null
    }
    if (getDisplaySignature() === signature) {
      cachedDisplaySignature = signature
      cachedCutoutsByDisplay = parsed
    }
    return parsed
  })()
  inFlightQuery = request
  try {
    return await request
  } finally {
    if (inFlightQuery === request) {
      inFlightQuery = null
    }
  }
}

function readWindowDisplay(window: BrowserWindow): Display | null {
  try {
    return screen.getDisplayMatching(window.getBounds())
  } catch {
    return null
  }
}

function sendToWindow(window: BrowserWindow, channel: string, payload: unknown): void {
  if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
    window.webContents.send(channel, payload)
  }
}

function emitSimpleFullScreenChanged(window: BrowserWindow, active: boolean): void {
  const listeners = lifecycleListeners.get(window)
  if (!listeners) {
    return
  }
  for (const listener of Array.from(listeners)) {
    listener(active)
  }
}

export function onWindowSimpleFullScreenChanged(
  window: BrowserWindow,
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

export function isMacSimpleFullScreen(window: BrowserWindow): boolean {
  if (process.platform !== 'darwin' || window.isDestroyed()) {
    return false
  }
  try {
    return typeof window.isSimpleFullScreen === 'function' && window.isSimpleFullScreen() === true
  } catch {
    return false
  }
}

export function isWindowInAnyFullScreen(window: BrowserWindow): boolean {
  if (window.isDestroyed()) {
    return false
  }
  return window.isFullScreen() || isMacSimpleFullScreen(window)
}

export function getWindowNotchCutout(window: BrowserWindow): WindowNotchCutout | null {
  return trackedWindows.get(window)?.cutout ?? null
}

function setWindowNotchCutout(window: BrowserWindow, cutout: WindowNotchCutout | null): void {
  const tracked = trackedWindows.get(window)
  if (tracked) {
    if (notchCutoutsEqual(tracked.cutout, cutout)) {
      return
    }
    tracked.cutout = cutout
  }
  sendToWindow(window, 'window:notch-cutout-changed', cutout)
}

function fallbackToNativeFullScreen(window: BrowserWindow, reason: string): 'fallback-native' {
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

function untrackWindow(window: BrowserWindow): void {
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

async function refreshTrackedWindow(window: BrowserWindow, forceRefresh: boolean): Promise<void> {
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
  const cutouts = await queryDisplayNotchCutouts(forceRefresh)
  if (!trackedWindows.has(window) || window.isDestroyed() || !isMacSimpleFullScreen(window)) {
    return
  }
  const display = readWindowDisplay(window)
  if (!cutouts || !display || !cutouts.has(display.id)) {
    fallbackToNativeFullScreen(window, 'display notch geometry unavailable after display change')
    return
  }
  const currentBounds = window.getBounds()
  const targetBounds =
    !boundsEqual(currentBounds, display.bounds) && forceRefresh ? display.bounds : currentBounds
  if (targetBounds !== currentBounds) {
    window.setBounds(targetBounds)
  }
  const cutout = resolveNotchCutoutForWindow(
    display.bounds,
    targetBounds,
    cutouts.get(display.id) ?? null
  )
  tracked.displayId = display.id
  setWindowNotchCutout(window, cutout)
}

function handleDisplayTopologyChange(): void {
  invalidateMacNotchCache()
  for (const window of Array.from(trackedWindows.keys())) {
    void refreshTrackedWindow(window, true)
  }
}

function trackWindow(
  window: BrowserWindow,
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

export function setMacNotchFullScreenEnabled(enabled: boolean): void {
  settingEnabled = enabled
  if (!enabled) {
    for (const window of Array.from(trackedWindows.keys())) {
      exitMacNotchFullScreen(window)
    }
  }
}

export async function enterMacNotchFullScreen(
  window: BrowserWindow
): Promise<'simple' | 'fallback-native' | 'skipped'> {
  if (process.platform !== 'darwin' || window.isDestroyed() || window.isFullScreen()) {
    return 'skipped'
  }
  if (isMacSimpleFullScreen(window)) {
    await refreshTrackedWindow(window, false)
    return 'simple'
  }
  const generation = (pendingEnterGenerations.get(window) ?? 0) + 1
  pendingEnterGenerations.set(window, generation)

  const cutouts = await queryDisplayNotchCutouts(false)
  if (
    pendingEnterGenerations.get(window) !== generation ||
    window.isDestroyed() ||
    window.isFullScreen() ||
    !settingEnabled
  ) {
    return 'skipped'
  }

  const display = readWindowDisplay(window)
  if (!cutouts || !display || !cutouts.has(display.id)) {
    return fallbackToNativeFullScreen(window, 'display notch geometry unavailable')
  }

  const cutout = resolveNotchCutoutForWindow(
    display.bounds,
    display.bounds,
    cutouts.get(display.id) ?? null
  )
  // Publish the cutout before resizing so tabs never paint behind the notch on the first frame.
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
    cutouts.get(liveDisplay.id) ?? null
  )
  trackWindow(window, liveDisplay.id, liveCutout)
  if (!notchCutoutsEqual(cutout, liveCutout)) {
    sendToWindow(window, 'window:notch-cutout-changed', liveCutout)
  }
  sendToWindow(window, 'window:fullscreen-changed', true)
  emitSimpleFullScreenChanged(window, true)
  return 'simple'
}

export function exitMacNotchFullScreen(window: BrowserWindow): void {
  pendingEnterGenerations.set(window, (pendingEnterGenerations.get(window) ?? 0) + 1)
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

export function toggleWindowFullScreen(window: BrowserWindow, notchEnabled: boolean): void {
  if (window.isDestroyed()) {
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
