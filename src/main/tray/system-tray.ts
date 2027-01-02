import { Menu, Tray, nativeTheme, screen, type NativeImage } from 'electron'
import { isLinuxTrayHostRegistered } from './linux-tray-host'
import { deferAppKitSceneMutation } from '../window/desktop-integration/appkit-scene-mutation'
import { createAppIconImage } from '../window/desktop-integration/app-icon'
import { translateMain } from '../i18n/main-i18n'
import { pendingUpdaterSetupRegistration } from '../updater/lifecycle/updater-setup-registration'
import { buildTrayMenu, safeMenuAction } from './system-tray-menu'
import { composeTrayAttentionIcon, tintTrayTemplateForAttention } from './tray-attention-icon'
import {
  createMacAttentionLayers,
  createMacMenuBarImage,
  stampMacDevBadge
} from './mac-menu-bar-image'
import { MacMenuBarTray, waitForMacMenuBarRetirement } from './mac-menu-bar-tray'
import { isWindowlessLaunch } from '../window/activation/foreground-activation-policy'

import type { MenuBarQACommand } from './mac-menu-bar-protocol'
import {
  awaitMacIconShown,
  inProcessMenuBarHost,
  launchMacMenuBarHost,
  markMacIconShown,
  markMacMenuBarHelperUnavailable,
  reportMenuBarHost
} from './mac-menu-bar-host'

export type SystemTray = Tray | MacMenuBarTray

export type SystemTrayOptions = {
  /** App icon id from settings; the tray reuses the app icon image. */
  appIcon: unknown
  /** True for dev/unpackaged instances; shows a DEV marker on the tray. */
  isDevInstance: boolean
  /** Worktree/branch label identifying the dev instance, when known. */
  devInstanceLabel: string | null
  /** Restore + show + focus the main window (recreating it if needed). */
  onOpen: () => void
  /** Restore the main window and open its Settings surface. */
  onOpenSettings: () => void
  /** Run the existing user-initiated update check. */
  onCheckForUpdates: () => void
  /** Caller must mark quit intent; serve-mode user Quit may close only desktop windows. */
  onQuit: () => void
  /** Confirm, then quit with every terminal session stopped; omitted where the item must not show (serve mode). */
  onQuitAndStopAllSessions?: () => void
  /** Buckets the macOS menu-bar helper rollout. */
  installId: string | null
  onCreated?: () => void
}

// Keep a live reference or Electron GC removes the tray icon.
let tray: SystemTray | null = null
let trayOptions: SystemTrayOptions | null = null

// Cache the plain icon so attention changes do not reload the app PNG.
let baseTrayImage: NativeImage | null = null

// Remember attention before deferred tray creation so its first image is current.
let attentionActive = false

// Keep dev identity across attention-triggered tooltip rebuilds.
let devIndicator: { label: string | null } | null = null

let nativeThemeUpdatedListener: (() => void) | null = null
let displayMetricsListener: (() => void) | null = null

// Per-worktree tooltips distinguish concurrent dev instances.
function baseTooltip(): string {
  if (!devIndicator) {
    return 'Orca'
  }
  return devIndicator.label ? `Orca DEV (${devIndicator.label})` : 'Orca DEV'
}

// Windows shows only the 1x image, in a slot of 16px times the primary display's scale.
function trayIconSize(): number {
  return process.platform === 'linux' ? 32 : Math.round(16 * screen.getPrimaryDisplay().scaleFactor)
}

function createAppTrayImage(appIcon: unknown): NativeImage {
  const size = trayIconSize()
  return createAppIconImage(appIcon).resize({ width: size, height: size })
}

/** Electron's in-process tray takes one image, so the glyph color is fixed from Orca's theme, not the menu bar's. */
function createFlatMacAttentionImage(base: NativeImage): NativeImage {
  const useLightGlyph = nativeTheme.shouldUseDarkColors
  const image = composeTrayAttentionIcon(tintTrayTemplateForAttention(base, useLightGlyph))
  if (base.getScaleFactors().includes(2)) {
    // toBitmap reads 1x only; explicitly rebuild the 2x representation for Retina.
    const retinaImage = composeTrayAttentionIcon(
      tintTrayTemplateForAttention(base, useLightGlyph, 2)
    )
    image.addRepresentation({ scaleFactor: 2, dataURL: retinaImage.toDataURL() })
  }
  image.setTemplateImage(false)
  return image
}

function applyTrayImage(): void {
  if (!tray || tray.isDestroyed() || !baseTrayImage) {
    return
  }

  if (process.platform === 'darwin') {
    if (attentionActive) {
      try {
        if (tray instanceof MacMenuBarTray) {
          const { glyph, dot } = createMacAttentionLayers(baseTrayImage)
          tray.setImage(glyph, dot)
        } else {
          tray.setImage(createFlatMacAttentionImage(baseTrayImage))
        }
        tray.setToolTip(
          devIndicator
            ? `${baseTooltip()} - ${translateMain('tray.activityWaitingSuffix', 'activity waiting')}`
            : translateMain('tray.activityWaiting', 'Orca - activity waiting')
        )
        return
      } catch (error) {
        // Native theme/bell callbacks are not guarded; image failures must fall back rather than escape into main.
        console.warn('[system-tray] macOS attention icon failed; showing plain icon', error)
      }
    }

    baseTrayImage.setTemplateImage(true)
    tray.setImage(baseTrayImage)
    tray.setToolTip(baseTooltip())
    return
  }

  tray.setImage(attentionActive ? composeTrayAttentionIcon(baseTrayImage) : baseTrayImage)
}

// Coalesce repaint bursts and read current state in the deferred turn so dropped schedules cannot apply stale icons.
let trayImageRepaintPending = false

// NSStatusItem scene writes inside AppKit callouts deadlock main; defer them to a fresh turn.
function scheduleTrayImage(): void {
  if (trayImageRepaintPending) {
    return
  }
  trayImageRepaintPending = true
  deferAppKitSceneMutation(() => {
    trayImageRepaintPending = false
    applyTrayImage()
  })
}

function watchMacAppearance(): void {
  if (nativeThemeUpdatedListener) {
    return
  }
  nativeThemeUpdatedListener = () => {
    if (attentionActive) {
      // Appearance callbacks originate inside AppKit; defer native writes.
      scheduleTrayImage()
    }
  }
  nativeTheme.on('updated', nativeThemeUpdatedListener)
}

function stopWatchingMacAppearance(): void {
  if (!nativeThemeUpdatedListener) {
    return
  }
  nativeTheme.removeListener('updated', nativeThemeUpdatedListener)
  nativeThemeUpdatedListener = null
}

function watchWindowsDisplayScale(): void {
  if (displayMetricsListener) {
    return
  }
  displayMetricsListener = () => {
    if (trayOptions && baseTrayImage && baseTrayImage.getSize().width !== trayIconSize()) {
      baseTrayImage = createAppTrayImage(trayOptions.appIcon)
      applyTrayImage()
    }
  }
  screen.on('display-metrics-changed', displayMetricsListener)
}

function stopWatchingWindowsDisplayScale(): void {
  if (!displayMetricsListener) {
    return
  }
  screen.removeListener('display-metrics-changed', displayMetricsListener)
  displayMetricsListener = null
}

/** A hidden launch on the user's own profile keeps its icon: Open there is a way back to its window (#31409). */
function isHiddenAutomationLaunch(opts: SystemTrayOptions): boolean {
  return (
    isWindowlessLaunch() &&
    (opts.isDevInstance || Boolean(process.env.ORCA_E2E_USER_DATA_DIR)) &&
    process.env.ORCA_E2E_MENU_BAR !== '1'
  )
}

/** Create at most one tray per desktop process. */
export function createSystemTray(opts: SystemTrayOptions): SystemTray | null {
  if (isHiddenAutomationLaunch(opts)) {
    return null
  }
  try {
    return createSystemTrayForPlatform(opts)
  } catch (error) {
    if (process.platform !== 'linux') {
      throw error
    }
    console.warn('[system-tray] Linux tray creation failed', error)
    void destroySystemTray()
    return null
  }
}

function createSystemTrayForPlatform(opts: SystemTrayOptions): SystemTray | null {
  if (!['win32', 'darwin', 'linux'].includes(process.platform)) {
    return null
  }
  if (process.platform === 'darwin') {
    awaitMacIconShown(opts.onCreated)
  }
  if (tray && !tray.isDestroyed()) {
    return tray
  }
  if (process.platform === 'darwin' && launchMacMenuBarHost(opts.installId) === 'off') {
    return null
  }

  devIndicator = opts.isDevInstance ? { label: opts.devInstanceLabel } : null

  if (process.platform === 'darwin') {
    baseTrayImage = createMacMenuBarImage()
    if (!baseTrayImage) {
      return null
    }
    if (devIndicator) {
      baseTrayImage = stampMacDevBadge(baseTrayImage)
    }
  } else {
    baseTrayImage = createAppTrayImage(opts.appIcon)
  }

  // The helper owns NSStatusItem so AppKit scene deadlocks cannot freeze main.
  if (process.platform === 'darwin' && launchMacMenuBarHost(opts.installId) === 'helper') {
    const helperTray: MacMenuBarTray = new MacMenuBarTray(baseTrayImage, {
      onCreated: () => markMacIconShown(true),
      onOwnerChange: (owned) => reportMenuBarHost(owned ? 'helper' : null),
      onUnavailable: (reason) => {
        // Recorded now so a toggle before the deferred swap can't relaunch the helper with fresh strikes.
        markMacMenuBarHelperUnavailable(reason === 'fallback' ? 'in-process' : 'off')
        deferAppKitSceneMutation(() => replaceFailedHelperTray(helperTray, reason))
      }
    })
    tray = helperTray
  } else {
    tray = createNativeTray(baseTrayImage, opts)
  }
  applyTrayImage()
  trayOptions = opts
  setTrayMenu(opts)
  if (process.platform !== 'darwin') {
    tray.setToolTip(baseTooltip())
    if (process.platform === 'win32') {
      watchWindowsDisplayScale()
    }
  } else {
    watchMacAppearance()
    void pendingUpdaterSetupRegistration()?.then(rebuildSystemTrayMenu)
  }
  return tray
}

function createNativeTray(image: NativeImage, opts: SystemTrayOptions): Tray {
  if (process.platform === 'darwin') {
    // Tagged before creation, which can itself hit the AppKit deadlock.
    reportMenuBarHost(inProcessMenuBarHost())
  }
  const nativeTray = new Tray(image)
  if (process.platform !== 'darwin') {
    // Left-click restores on Windows; on Linux, activation depends on the desktop environment.
    nativeTray.on(
      'click',
      safeMenuAction(() => opts.onOpen())
    )
  } else {
    markMacIconShown(true)
  }
  return nativeTray
}

// A helper that can't start falls back to the in-process icon; one that starts and keeps hanging
// would hang main the same way in-process, so the icon stays off for this launch instead.
function replaceFailedHelperTray(failed: MacMenuBarTray, reason: 'fallback' | 'off'): void {
  if (tray !== failed || !trayOptions || !baseTrayImage) {
    return
  }
  void failed.destroy()
  if (reason === 'off') {
    // Nothing shows an icon for the rest of this launch; also stops the appearance watch that fed it.
    void destroySystemTray()
    return
  }
  tray = createNativeTray(baseTrayImage, trayOptions)
  setTrayMenu(trayOptions)
  applyTrayImage()
}

function setTrayMenu(opts: SystemTrayOptions): void {
  const menu = buildTrayMenu(opts, devIndicator ? baseTooltip() : null)
  if (tray instanceof MacMenuBarTray) {
    tray.setMenu(menu)
  } else {
    tray?.setContextMenu(Menu.buildFromTemplate(menu))
  }
}

/** Refreshes translated labels without recreating the tray or its actions. */
export function rebuildSystemTrayMenu(): void {
  // Native tray writes must run outside AppKit callbacks.
  deferAppKitSceneMutation(() => {
    if (!tray || tray.isDestroyed() || !trayOptions) {
      return
    }
    setTrayMenu(trayOptions)
    applyTrayImage()
  })
}

/** Applies the persisted macOS visibility preference without affecting Windows. */
export function setMacMenuBarIconVisible(
  visible: boolean,
  opts: SystemTrayOptions
): SystemTray | null {
  if (process.platform !== 'darwin') {
    return null
  }
  if (!visible) {
    void destroySystemTray()
    return null
  }
  return createSystemTray(opts)
}

/** Bell/completion attention survives pre-creation calls; notification/visibility flow clears it on reveal. Safe without a tray. */
export function setTrayAttention(active: boolean): void {
  if (attentionActive === active) {
    return
  }
  // Set dedup state synchronously; defer only native scene writes or rapid show/hide races mis-dedupe.
  attentionActive = active
  scheduleTrayImage()
}

/** Linux only: elsewhere the dot means the main window is hidden, which focusing another window leaves true. */
export function clearTrayAttentionOnFocus(): void {
  if (process.platform === 'linux') {
    setTrayAttention(false)
  }
}

export function destroySystemTray(): Promise<void> {
  stopWatchingMacAppearance()
  stopWatchingWindowsDisplayScale()
  if (tray && process.platform === 'darwin') {
    reportMenuBarHost(null)
    markMacIconShown(false)
  }
  if (tray && !tray.isDestroyed()) {
    void tray.destroy()
  }
  tray = null
  trayOptions = null
  baseTrayImage = null
  // Notification/visibility flow owns attention; preserve its dot across menu-bar icon hide/show.
  return process.platform === 'darwin' ? waitForMacMenuBarRetirement() : Promise.resolve()
}

export function inspectSystemTrayForQA(command: MenuBarQACommand): Promise<unknown> {
  return tray instanceof MacMenuBarTray
    ? tray.inspectForQA(command)
    : Promise.reject(new Error('Native menu bar helper unavailable'))
}

export async function canHideToSystemTray(): Promise<boolean> {
  const currentTray = tray
  if (!currentTray || currentTray.isDestroyed()) {
    return false
  }
  const available = process.platform !== 'linux' || (await isLinuxTrayHostRegistered())
  return available && tray === currentTray && !currentTray.isDestroyed()
}
