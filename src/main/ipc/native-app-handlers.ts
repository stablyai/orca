import { access } from 'node:fs/promises'
import { hostname } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, ipcMain } from 'electron'
import type { AppIdentity } from '../../shared/app-lifecycle/identity/app-identity'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { reportUnreadDockBadgeCount } from '../dock/unread-dock-badge-coordinator'
import {
  reportMenuBarActivitySnapshot,
  reportUnreadMenuBarCount,
  setMenuBarActivityPreferenceReader
} from '../dock/unread-menu-bar-coordinator'
import { setMainUiLanguage } from '../i18n/main-i18n'
import { getSystemLanguageDetection } from '../i18n/system-language'
import { rebuildAppMenu } from '../menu/register-app-menu'
import { getDevInstanceIdentity } from '../startup/profile-startup/dev-instance-identity'
import { isProfileStateSaveDelayed } from '../startup/profile-startup/profile-state-save-delay'
import { setBeforeRelaunchHook } from '../startup/quit/app-relaunch'
import {
  isInstalledBundleReplaced,
  recordLaunchBundleIdentity
} from '../startup/quit/installed-bundle-replacement'
import { rebuildSystemTrayMenu } from '../tray/system-tray'
import { resolveSenderWindow } from '../window/app-window-routing'
import { setWindowMaterialSuppressed } from '../window/presentation/window-material-suppression'
import { readCommandStdout } from './keyboard/macos-keyboard-input-source'
import { registerMacKeyboardLayoutChangeNotifications } from './keyboard/macos-keyboard-layout-change-notifications'
import { registerMacSymbolicHotkeysProbeHandler } from './keyboard/macos-symbolic-hotkeys-probe'
import { handleAppQuitRequest } from './renderer-requests/app-quit-request'
import { isOrcaAppWindowRenderer } from './renderer-requests/app-restart-request'
import { isFullTrustUIRenderer } from './ui'

export type NativeAppSettingsSource = Pick<NativeSettingsProjection, 'getSettings'>

export type RegisterNativeAppHandlersOptions = {
  onBeforeRelaunch?: () => void | Promise<void>
  /** Ordinary user quit, the same path as the app menu and tray Quit. */
  onQuit?: () => void
}

const NATIVE_APP_IPC_CHANNELS = [
  'app:isProfileStateSaveDelayed',
  'app:getSystemLanguageDetection',
  'app:getWindowsAdministratorStatus',
  'app:getMacosUpgradeSupport',
  'app:getFeatureWallAssetBaseUrl',
  'app:getLocalHostname',
  'app:getIdentity',
  'wsl:isAvailable',
  'wsl:listDistros',
  'wsl:resolveMappedDrivePath',
  'pwsh:isAvailable',
  'gitBash:isAvailable',
  'app:getKeyboardInputSourceId',
  'app:getKeyboardLayoutSnapshot',
  'app:setWindowMaterialSuppressed',
  'app:isInstalledBundleReplaced',
  'app:quit',
  'app:setUnreadDockBadgeCount',
  'app:setUnreadMenuBarCount',
  'app:setMenuBarActivitySnapshot',
  'app:getMacCapturedDigitRowChords'
] as const

async function resolveDevFeatureWallAssetDir(): Promise<string> {
  const relativeDir = path.join('resources', 'onboarding', 'feature-wall')
  const candidates = [
    path.join(app.getAppPath(), relativeDir),
    path.resolve(app.getAppPath(), '..', '..', relativeDir),
    path.join(process.cwd(), relativeDir)
  ]
  for (const candidate of candidates) {
    try {
      await access(candidate)
      return candidate
    } catch {
      // E2E app paths can be out/main while resources remain at the repository root.
    }
  }
  return candidates[0]
}

async function getFeatureWallAssetBaseUrl(): Promise<string> {
  const assetDir = app.isPackaged
    ? path.join(process.resourcesPath, 'onboarding', 'feature-wall')
    : await resolveDevFeatureWallAssetDir()

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    const vitePath = assetDir.split(path.sep).join('/')
    const absoluteVitePath = vitePath.startsWith('/') ? vitePath : `/${vitePath}`
    // Dev HTTP origins cannot load file images; serve media through Vite /@fs.
    return new URL(`/@fs${absoluteVitePath}/`, process.env.ELECTRON_RENDERER_URL).toString()
  }

  return `${pathToFileURL(assetDir).toString()}/`
}

/** Registers Store-free app, keyboard, and host-probe IPC channels shared by main and backend modes. */
export function registerNativeAppHandlers(
  nativeSettings: NativeAppSettingsSource,
  options: RegisterNativeAppHandlersOptions = {}
): () => void {
  setBeforeRelaunchHook(options.onBeforeRelaunch)
  recordLaunchBundleIdentity()
  for (const channel of NATIVE_APP_IPC_CHANNELS) {
    ipcMain.removeHandler?.(channel)
  }
  const disposeKeyboardNotifications = registerMacKeyboardLayoutChangeNotifications()
  ipcMain.handle('app:isProfileStateSaveDelayed', isProfileStateSaveDelayed)
  ipcMain.handle('app:getSystemLanguageDetection', (_event, preferences: unknown) => {
    const previous = getSystemLanguageDetection()
    const detection = getSystemLanguageDetection(
      Array.isArray(preferences) && preferences.every((tag) => typeof tag === 'string')
        ? preferences
        : undefined
    )
    if (detection !== previous && nativeSettings.getSettings().uiLanguage === 'system') {
      void setMainUiLanguage('system')
        .then(() => {
          rebuildAppMenu()
          rebuildSystemTrayMenu()
        })
        .catch((error) => console.warn('[app] failed to refresh system language menus:', error))
    }
    return detection
  })
  ipcMain.handle('app:getWindowsAdministratorStatus', async () =>
    (await import('../windows/windows-administrator-status')).getWindowsAdministratorStatus()
  )
  ipcMain.handle('app:getMacosUpgradeSupport', async (_event, minimumMacosVersion: unknown) =>
    (await import('../macos-update-requirement/macos-upgrade-support')).getMacosUpgradeSupport(
      minimumMacosVersion
    )
  )
  ipcMain.handle('app:getFeatureWallAssetBaseUrl', (): Promise<string> =>
    getFeatureWallAssetBaseUrl()
  )
  ipcMain.handle('app:getLocalHostname', (): string => hostname())
  ipcMain.handle('app:getIdentity', (): AppIdentity => {
    const identity = getDevInstanceIdentity(!app.isPackaged)
    return {
      name: identity.name,
      isDev: identity.isDev,
      devLabel: identity.devLabel,
      devBranch: identity.devBranch,
      devWorktreeName: identity.devWorktreeName,
      devRepoRoot: identity.devRepoRoot,
      dockBadgeLabel: identity.dockBadgeLabel
    }
  })

  // Async probes avoid blocking PTY traffic and IPC for up to 5s per capability read.
  ipcMain.handle('wsl:isAvailable', async (): Promise<boolean> =>
    (await import('../wsl/discovery/wsl-availability')).isWslAvailableAsync()
  )
  ipcMain.handle('wsl:listDistros', async (): Promise<string[]> =>
    (await import('../wsl/discovery/distro-catalog')).listWslDistrosAsync()
  )
  ipcMain.handle(
    'wsl:resolveMappedDrivePath',
    async (_event, mappedPath: unknown): Promise<string | null> =>
      // Only a user's add, drop or move asks here; the background menu reads saved answers instead.
      (await import('../wsl/filesystem/wsl-mapped-drive-share')).resolveWslMappedDrivePath(
        mappedPath,
        undefined,
        { userAct: true }
      )
  )
  ipcMain.handle('pwsh:isAvailable', async (): Promise<boolean> =>
    (
      await import('../providers/shell-launch/windows/powershell-launch-async')
    ).isWindowsPwshInstalledAsync()
  )
  ipcMain.handle('gitBash:isAvailable', async (): Promise<boolean> =>
    (await import('../pty/shell-startup/git-bash')).refreshGitBashAvailabilityAsync()
  )

  // The selected IME identity must win over its US-shaped backing keyboard layout.
  ipcMain.handle('app:getKeyboardInputSourceId', async (): Promise<string | null> => {
    if (process.platform !== 'darwin') {
      return null
    }
    try {
      // Focus-in probes must not block the main loop.
      const { readKeyboardInputSourceId } = await import('./keyboard/macos-keyboard-input-source')
      const trimmed = (await readKeyboardInputSourceId())?.trim() ?? ''
      return trimmed.length > 0 ? trimmed : null
    } catch {
      // A failed probe must not promote an IME's backing layout into an Alt default.
      return null
    }
  })
  ipcMain.handle('app:getKeyboardLayoutSnapshot', async () =>
    (await import('./keyboard/macos-keyboard-layout-snapshot')).readMacKeyboardLayoutSnapshot()
  )
  ipcMain.handle('app:setWindowMaterialSuppressed', (event, suppressed: unknown) => {
    const window = isFullTrustUIRenderer(event.sender) ? resolveSenderWindow(event.sender) : null
    if (window && typeof suppressed === 'boolean') {
      setWindowMaterialSuppressed(window, suppressed)
    }
  })
  ipcMain.handle(
    'app:isInstalledBundleReplaced',
    (event) => isOrcaAppWindowRenderer(event.sender) && isInstalledBundleReplaced()
  )
  ipcMain.handle('app:quit', (event) => handleAppQuitRequest(event, () => options.onQuit?.()))
  registerMacSymbolicHotkeysProbeHandler(readCommandStdout)
  const isMenuBarActivityEnabled = (): boolean => {
    const settings =
      typeof nativeSettings.getSettings === 'function' ? nativeSettings.getSettings() : undefined
    return (
      settings?.showMenuBarIcon !== false && settings?.notifications?.menuBarUnreadCount === true
    )
  }
  setMenuBarActivityPreferenceReader(isMenuBarActivityEnabled)
  ipcMain.handle('app:setUnreadDockBadgeCount', (event, count: number) => {
    reportUnreadDockBadgeCount(event.sender.id, count)
  })
  ipcMain.handle('app:setUnreadMenuBarCount', (event, count: number) => {
    reportUnreadMenuBarCount(event.sender.id, isMenuBarActivityEnabled() ? count : 0)
  })
  ipcMain.handle('app:setMenuBarActivitySnapshot', (event, snapshot: unknown) => {
    reportMenuBarActivitySnapshot(event.sender.id, snapshot)
  })

  return () => {
    setMenuBarActivityPreferenceReader(null)
    disposeKeyboardNotifications?.()
    for (const channel of NATIVE_APP_IPC_CHANNELS) {
      ipcMain.removeHandler?.(channel)
    }
  }
}
