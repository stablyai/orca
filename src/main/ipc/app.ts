import { getSystemLanguageDetection } from '../i18n/system-language'
import { setMainUiLanguage } from '../i18n/main-i18n'
import { rebuildAppMenu } from '../menu/register-app-menu'
import { existsSync } from 'node:fs'
import { hostname } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { AppIdentity } from '../../shared/app-lifecycle/identity/app-identity'
import type { GpuPreferenceStatus } from '../../shared/settings/gpu-preference'
// Static: the launch choice lives in this module's state, recorded during preflight.
import { getLaunchedGpuPreference } from '../startup/gpu-preference/gpu-preference-marker'
import { waitForGpuPreferenceRegistrySync } from '../startup/gpu-preference/windows-gpu-preference-sync-queue'
import type { MarkdownDocument } from '../../shared/file-listing/file-document'
import type { FloatingTerminalCwdRequest } from '../../shared/ui-chrome/ui-chrome-types'
import {
  announceRuntimeRelaunch,
  relaunchApp,
  runBeforeRelaunchCleanup,
  scheduleAppRelaunchExit
} from '../startup/quit/app-relaunch'
import {
  isInstalledBundleReplaced,
  recordLaunchBundleIdentity
} from '../startup/quit/installed-bundle-replacement'
import { setWindowMaterialSuppressed } from '../window/presentation/window-material-suppression'
import { isTrustedUIRenderer } from './ui'
import { handleAppQuitRequest } from './renderer-requests/app-quit-request'
import {
  isOrcaAppWindowRenderer,
  routeAppRestartRequest
} from './renderer-requests/app-restart-request'
import { quitProcess } from '../startup/quit/process-quit-request'
import type { Store } from '../persistence/loading-store/store'
import { getDevInstanceIdentity } from '../startup/profile-startup/dev-instance-identity'
import { setUnreadDockBadgeCount } from '../dock/unread-badge'
import {
  destroySystemTray,
  inspectSystemTrayForQA,
  rebuildSystemTrayMenu
} from '../tray/system-tray'
import { registerMacSymbolicHotkeysProbeHandler } from './keyboard/macos-symbolic-hotkeys-probe'
import { registerRendererShutdownCheckpointHandler } from './renderer-shutdown-checkpoint'
import type { RendererShutdownCheckpointService } from '../core-desktop/renderer-shutdown-checkpoint-service'
import { registerMacKeyboardLayoutChangeNotifications } from './keyboard/macos-keyboard-layout-change-notifications'
import { isProfileStateSaveDelayed } from '../startup/profile-startup/profile-state-save-delay'
import { readCommandStdout } from './keyboard/macos-keyboard-input-source'

// A relaunch must not race the registry write that picks its GPU, nor hang on reg.exe.
const GPU_REGISTRY_SYNC_DRAIN_MS = 3_000

type RegisterAppHandlersOptions = {
  rendererCheckpoint: RendererShutdownCheckpointService
  onBeforeRelaunch?: () => void | Promise<void>
  onRelaunchCommitted?: () => void
  /** Only for app:relaunch, whose app.exit(0) is committed and skips will-quit. */
  onBeforeRelaunchExit?: () => void | Promise<void>
  /** Ordinary user quit, the same path as the app menu and tray Quit. */
  onQuit?: () => void
}

async function pickFloatingMarkdownDocument(
  event: IpcMainInvokeEvent
): Promise<MarkdownDocument | null> {
  const [
    { ensureDefaultFloatingWorkspacePath },
    { isMarkdownDocumentName, markdownDocumentFromFilePath }
  ] = await Promise.all([
    import('./worktrees/floating-workspace-directory'),
    import('../../shared/file-listing/markdown-document-paths')
  ])
  const cwd = await ensureDefaultFloatingWorkspacePath()
  const options = {
    defaultPath: cwd,
    properties: ['openFile'],
    filters: [{ name: 'Markdown', extensions: ['md', 'mdx', 'markdown'] }]
  } satisfies Electron.OpenDialogOptions
  const parentWindow = BrowserWindow.fromWebContents(event.sender)
  const result = parentWindow
    ? await dialog.showOpenDialog(parentWindow, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) {
    return null
  }
  const filePath = result.filePaths[0]
  if (!isMarkdownDocumentName(filePath)) {
    throw new Error('Selected file is not a markdown document.')
  }
  return markdownDocumentFromFilePath(cwd, filePath, { outsideRootRelativePath: 'basename' })
}

async function pickFloatingWorkspaceDirectory(
  event: IpcMainInvokeEvent,
  store: Store
): Promise<string | null> {
  const parentWindow = BrowserWindow.fromWebContents(event.sender)
  const options = {
    // Creation belongs to explicit file actions; this picker selects existing directories.
    properties: ['openDirectory']
  } satisfies Electron.OpenDialogOptions
  const result = parentWindow
    ? await dialog.showOpenDialog(parentWindow, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) {
    return null
  }
  const selectedDir = result.filePaths[0]
  // Only picker-approved paths may become the floating terminal cwd.
  const { trustFloatingWorkspaceDirectory } =
    await import('./worktrees/floating-workspace-directory')
  await trustFloatingWorkspaceDirectory(store, selectedDir)
  return selectedDir
}

function getFeatureWallAssetBaseUrl(): string {
  const assetDir = app.isPackaged
    ? path.join(process.resourcesPath, 'onboarding', 'feature-wall')
    : resolveDevFeatureWallAssetDir()

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    const vitePath = assetDir.split(path.sep).join('/')
    const absoluteVitePath = vitePath.startsWith('/') ? vitePath : `/${vitePath}`
    // Dev HTTP origins cannot load file images; serve media through Vite /@fs.
    return new URL(`/@fs${absoluteVitePath}/`, process.env.ELECTRON_RENDERER_URL).toString()
  }

  return `${pathToFileURL(assetDir).toString()}/`
}

function resolveDevFeatureWallAssetDir(): string {
  const relativeDir = path.join('resources', 'onboarding', 'feature-wall')
  const candidates = [
    path.join(app.getAppPath(), relativeDir),
    path.resolve(app.getAppPath(), '..', '..', relativeDir),
    path.join(process.cwd(), relativeDir)
  ]

  // E2E app paths can be out/main while resources remain at the repository root.
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]
}

export function registerAppHandlers(store: Store, options: RegisterAppHandlersOptions): void {
  recordLaunchBundleIdentity()
  if (process.env.ORCA_E2E_MENU_BAR === '1' && process.env.ORCA_E2E_USER_DATA_DIR) {
    ipcMain.handle('e2e:menuBar', (event, command: unknown) => {
      if (
        !isTrustedUIRenderer(event.sender) ||
        !command ||
        typeof command !== 'object' ||
        !('operation' in command)
      ) {
        throw new Error('Menu bar QA request unavailable')
      }
      if (command.operation === 'inspect' || command.operation === 'tracking') {
        return inspectSystemTrayForQA({ operation: command.operation })
      }
      if (
        command.operation === 'invoke' &&
        'action' in command &&
        (command.action === 'open' ||
          command.action === 'settings' ||
          command.action === 'updates' ||
          command.action === 'quit-completely' ||
          command.action === 'quit')
      ) {
        return inspectSystemTrayForQA({ operation: 'invoke', action: command.action })
      }
      throw new Error('Invalid menu bar QA request')
    })
  }
  registerRendererShutdownCheckpointHandler(options.rendererCheckpoint)
  registerMacKeyboardLayoutChangeNotifications()
  ipcMain.handle('app:isProfileStateSaveDelayed', isProfileStateSaveDelayed)
  ipcMain.handle('app:getSystemLanguageDetection', (_event, preferences: unknown) => {
    const previous = getSystemLanguageDetection()
    const detection = getSystemLanguageDetection(
      Array.isArray(preferences) && preferences.every((tag) => typeof tag === 'string')
        ? preferences
        : undefined
    )
    if (detection !== previous && store.getSettings().uiLanguage === 'system') {
      void setMainUiLanguage('system')
        .then(() => {
          rebuildAppMenu()
          rebuildSystemTrayMenu()
        })
        .catch((error) => console.warn('[app] failed to refresh system language menus:', error))
    }
    return detection
  })
  ipcMain.handle('app:getWindowsAdministratorStatus', async () => {
    const { getWindowsAdministratorStatus } =
      await import('../windows/windows-administrator-status')
    return getWindowsAdministratorStatus()
  })
  ipcMain.handle('app:getGpuPreferenceStatus', async (): Promise<GpuPreferenceStatus> => {
    const { activeGpuDisplayName } =
      await import('../crash-reporting/capture/gpu-crash-diagnostics')
    let activeGpuName: string | null = null
    try {
      // Windows basic info often lacks the device name; complete info adds it.
      activeGpuName =
        activeGpuDisplayName(await app.getGPUInfo('basic')) ??
        activeGpuDisplayName(await app.getGPUInfo('complete'))
    } catch {
      // The GPU process may be gone; the launch choice is still known.
    }
    return { launchedWith: getLaunchedGpuPreference(), activeGpuName }
  })
  ipcMain.handle('app:getMacosUpgradeSupport', async (_event, minimumMacosVersion: unknown) => {
    const { getMacosUpgradeSupport } =
      await import('../macos-update-requirement/macos-upgrade-support')
    return getMacosUpgradeSupport(minimumMacosVersion)
  })

  ipcMain.handle('app:getFeatureWallAssetBaseUrl', (): string => getFeatureWallAssetBaseUrl())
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
  ipcMain.handle('wsl:isAvailable', async (): Promise<boolean> => {
    const { isWslAvailableAsync } = await import('../wsl/discovery/wsl-availability')
    return isWslAvailableAsync()
  })
  ipcMain.handle('wsl:listDistros', async (): Promise<string[]> => {
    const { listWslDistrosAsync } = await import('../wsl/discovery/distro-catalog')
    return listWslDistrosAsync()
  })
  ipcMain.handle(
    'wsl:resolveMappedDrivePath',
    async (_event, mappedPath: unknown): Promise<string | null> => {
      const { resolveWslMappedDrivePath } = await import('../wsl/filesystem/wsl-mapped-drive-share')
      // Only a user's add, drop or move asks here; the background menu reads saved answers instead.
      return resolveWslMappedDrivePath(mappedPath, undefined, { userAct: true })
    }
  )
  ipcMain.handle('pwsh:isAvailable', async (): Promise<boolean> => {
    const { isWindowsPwshInstalledAsync } =
      await import('../providers/shell-launch/windows/powershell-launch-async')
    return isWindowsPwshInstalledAsync()
  })
  ipcMain.handle('gitBash:isAvailable', async (): Promise<boolean> => {
    const { isGitBashAvailable } = await import('../pty/shell-startup/git-bash')
    return isGitBashAvailable()
  })

  // The selected IME identity must win over its US-shaped backing keyboard layout.
  ipcMain.handle('app:getKeyboardInputSourceId', async (): Promise<string | null> => {
    if (process.platform !== 'darwin') {
      return null
    }
    try {
      // Focus-in probes must not block the main loop.
      const { readKeyboardInputSourceId } = await import('./keyboard/macos-keyboard-input-source')
      const stdout = await readKeyboardInputSourceId()
      const trimmed = stdout?.trim() ?? ''
      return trimmed.length > 0 ? trimmed : null
    } catch {
      // A failed probe must not promote an IME's backing layout into an Alt default.
      return null
    }
  })

  ipcMain.handle('app:getKeyboardLayoutSnapshot', async () => {
    const { readMacKeyboardLayoutSnapshot } =
      await import('./keyboard/macos-keyboard-layout-snapshot')
    return readMacKeyboardLayoutSnapshot()
  })

  ipcMain.handle('app:setWindowMaterialSuppressed', (event, suppressed: unknown) => {
    const window = isTrustedUIRenderer(event.sender)
      ? BrowserWindow.fromWebContents(event.sender)
      : null
    if (window && typeof suppressed === 'boolean') {
      setWindowMaterialSuppressed(window, suppressed)
    }
  })

  ipcMain.handle('app:relaunch', async () => {
    await waitForGpuPreferenceRegistrySync(GPU_REGISTRY_SYNC_DRAIN_MS)
    // Delay teardown so the renderer can paint Restarting after cleanup.
    await runBeforeRelaunchCleanup(options.onBeforeRelaunch)
    await announceRuntimeRelaunch()
    await runBeforeRelaunchCleanup(options.onBeforeRelaunchExit)
    scheduleAppRelaunchExit(store, () => {
      // app.exit skips both quit hooks.
      options.onRelaunchCommitted?.()
      destroySystemTray()
    })
  })

  ipcMain.handle(
    'app:isInstalledBundleReplaced',
    (event) => isOrcaAppWindowRenderer(event.sender) && isInstalledBundleReplaced()
  )

  ipcMain.handle('app:quit', (event) => handleAppQuitRequest(event, () => options.onQuit?.()))

  ipcMain.handle('app:restart', async (event) => {
    if (routeAppRestartRequest(event.sender) === 'handed-to-main-window') {
      return
    }
    await waitForGpuPreferenceRegistrySync(GPU_REGISTRY_SYNC_DRAIN_MS)
    // Normal quit flushes daemon checkpoints and telemetry.
    await runBeforeRelaunchCleanup(options.onBeforeRelaunch)
    await announceRuntimeRelaunch()
    setTimeout(() => {
      relaunchApp('admin-restart')
      quitProcess()
    }, 150)
  })

  ipcMain.handle('app:restartAsAdministrator', async () => {
    const { prepareWindowsAdministratorRestart } =
      await import('../windows/windows-administrator-restart')
    const relaunchOptions = prepareWindowsAdministratorRestart()
    await waitForGpuPreferenceRegistrySync(GPU_REGISTRY_SYNC_DRAIN_MS)
    await runBeforeRelaunchCleanup(options.onBeforeRelaunch)
    await announceRuntimeRelaunch()
    setTimeout(() => {
      relaunchApp('windows-administrator', undefined, relaunchOptions)
      quitProcess()
    }, 150)
  })

  registerMacSymbolicHotkeysProbeHandler(readCommandStdout)

  ipcMain.handle('app:setUnreadDockBadgeCount', (_event, count: number) => {
    setUnreadDockBadgeCount(Number.isFinite(count) ? count : 0)
  })

  ipcMain.handle(
    'app:getFloatingTerminalCwd',
    async (_event, args?: FloatingTerminalCwdRequest) => {
      const { resolveFloatingTerminalCwd } =
        await import('./worktrees/floating-workspace-directory')
      return resolveFloatingTerminalCwd(store, args)
    }
  )

  ipcMain.handle('app:getFloatingMarkdownDirectory', async () => {
    const { ensureDefaultFloatingWorkspacePath } =
      await import('./worktrees/floating-workspace-directory')
    return ensureDefaultFloatingWorkspacePath()
  })

  ipcMain.handle('app:pickFloatingMarkdownDocument', (event) => pickFloatingMarkdownDocument(event))

  ipcMain.handle('app:pickFloatingWorkspaceDirectory', (event) =>
    pickFloatingWorkspaceDirectory(event, store)
  )
}
