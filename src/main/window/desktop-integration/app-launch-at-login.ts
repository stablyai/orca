import { app } from 'electron'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir as nodeHomedir } from 'node:os'
import path from 'node:path'
import { argvRequestsStartMinimized } from '../../../shared/app-lifecycle/launch/start-minimized-argv'
import type {
  AppLaunchAtLoginState,
  AppLaunchAtLoginUpdate
} from '../../../shared/app-lifecycle/launch/launch-at-login-types'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import {
  buildLinuxAutostartDesktopEntry,
  parseLinuxAutostartDesktopEntry,
  resolveLinuxAutostartDesktopFilePath,
  resolveLinuxAutostartExecPath
} from './linux-autostart-desktop-entry'
import {
  getWindowsLaunchAtLogin,
  setWindowsLaunchAtLogin,
  type ElectronLoginItemsAdapter
} from './windows-launch-at-login'

export type { ElectronLoginItemsAdapter }

const MACOS_START_MINIMIZED_MARKER_FILENAME = 'launch-at-login-start-minimized.json'

export type LaunchAtLoginFsAdapter = {
  mkdir: typeof mkdir
  readFile: typeof readFile
  rename: typeof rename
  rm: typeof rm
  writeFile: typeof writeFile
}

export type LaunchAtLoginEnvironment = {
  platform: NodeJS.Platform
  isPackaged: boolean
  execPath: string
  env: Readonly<Record<string, string | undefined>>
  homedir: string
  userDataPath: string
  electronLoginItems: ElectronLoginItemsAdapter
  fs: LaunchAtLoginFsAdapter
}

function createDefaultEnvironment(): LaunchAtLoginEnvironment {
  return {
    platform: process.platform,
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    env: process.env,
    homedir: nodeHomedir(),
    userDataPath: getCanonicalUserDataPath(),
    electronLoginItems: {
      getLoginItemSettings: (options) => app.getLoginItemSettings(options),
      setLoginItemSettings: (settings) => app.setLoginItemSettings(settings)
    },
    fs: { mkdir, readFile, rename, rm, writeFile }
  }
}

function isSupportedDesktopPlatform(platform: NodeJS.Platform): boolean {
  return platform === 'win32' || platform === 'darwin' || platform === 'linux'
}

function isErrnoCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

export function validateLaunchAtLoginUpdate(input: unknown): AppLaunchAtLoginUpdate {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('Invalid launch at login update payload.')
  }
  if (
    !('openAtLogin' in input) ||
    !('startMinimized' in input) ||
    typeof input.openAtLogin !== 'boolean' ||
    typeof input.startMinimized !== 'boolean'
  ) {
    throw new Error('Launch at login update requires boolean openAtLogin and startMinimized.')
  }
  return {
    openAtLogin: input.openAtLogin,
    startMinimized: input.openAtLogin && input.startMinimized
  }
}

async function atomicWriteFile(
  fsAdapter: LaunchAtLoginFsAdapter,
  targetPath: string,
  content: string,
  mode?: number
): Promise<void> {
  const dir = path.dirname(targetPath)
  await fsAdapter.mkdir(dir, { recursive: true })
  const tempPath = path.join(
    dir,
    `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  )
  let renamed = false
  try {
    await fsAdapter.writeFile(tempPath, content, {
      encoding: 'utf8',
      ...(mode === undefined ? {} : { mode })
    })
    await fsAdapter.rename(tempPath, targetPath)
    renamed = true
  } finally {
    if (!renamed) {
      await fsAdapter.rm(tempPath, { force: true }).catch(() => {})
    }
  }
}

function resolveMacStartMinimizedMarkerPath(userDataPath: string): string {
  return path.join(userDataPath, MACOS_START_MINIMIZED_MARKER_FILENAME)
}

async function readMacStartMinimizedMarker(
  userDataPath: string,
  fsAdapter: LaunchAtLoginFsAdapter
): Promise<boolean> {
  try {
    const raw = await fsAdapter.readFile(resolveMacStartMinimizedMarkerPath(userDataPath), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      'startMinimized' in parsed &&
      parsed.startMinimized === true
    )
  } catch {
    return false
  }
}

async function writeMacStartMinimizedMarker(
  userDataPath: string,
  enabled: boolean,
  fsAdapter: LaunchAtLoginFsAdapter
): Promise<void> {
  const targetPath = resolveMacStartMinimizedMarkerPath(userDataPath)
  if (!enabled) {
    await fsAdapter.rm(targetPath, { force: true })
    return
  }
  await atomicWriteFile(fsAdapter, targetPath, `${JSON.stringify({ startMinimized: true })}\n`)
}

export async function getLaunchAtLoginState(
  environment: LaunchAtLoginEnvironment = createDefaultEnvironment()
): Promise<AppLaunchAtLoginState> {
  if (!isSupportedDesktopPlatform(environment.platform)) {
    return {
      supported: false,
      canModify: false,
      unavailableReason: 'unsupported-platform',
      openAtLogin: false,
      startMinimized: false
    }
  }
  if (!environment.isPackaged) {
    return {
      supported: true,
      canModify: false,
      unavailableReason: 'unpackaged',
      openAtLogin: false,
      startMinimized: false
    }
  }

  if (environment.platform === 'win32') {
    return {
      supported: true,
      canModify: true,
      unavailableReason: null,
      ...getWindowsLaunchAtLogin(environment.execPath, environment.electronLoginItems)
    }
  }

  if (environment.platform === 'darwin') {
    const macSettings = environment.electronLoginItems.getLoginItemSettings()
    const openAtLogin = Boolean(macSettings.openAtLogin)
    const startMinimized = openAtLogin
      ? await readMacStartMinimizedMarker(environment.userDataPath, environment.fs)
      : false
    return {
      supported: true,
      canModify: true,
      unavailableReason: null,
      openAtLogin,
      startMinimized
    }
  }

  const desktopFilePath = resolveLinuxAutostartDesktopFilePath(environment.env, environment.homedir)
  try {
    const content = await environment.fs.readFile(desktopFilePath, 'utf8')
    return {
      supported: true,
      canModify: true,
      unavailableReason: null,
      ...parseLinuxAutostartDesktopEntry(content)
    }
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) {
      return {
        supported: true,
        canModify: true,
        unavailableReason: null,
        openAtLogin: false,
        startMinimized: false
      }
    }
    throw error
  }
}

export async function setLaunchAtLoginState(
  update: AppLaunchAtLoginUpdate,
  environment: LaunchAtLoginEnvironment = createDefaultEnvironment()
): Promise<AppLaunchAtLoginState> {
  const normalized = validateLaunchAtLoginUpdate(update)
  if (!isSupportedDesktopPlatform(environment.platform)) {
    throw new Error('Launch at login is not supported on this platform.')
  }
  if (!environment.isPackaged) {
    throw new Error('Launch at login is only available in the installed desktop app.')
  }

  if (environment.platform === 'win32') {
    setWindowsLaunchAtLogin(
      environment.execPath,
      environment.electronLoginItems,
      normalized.openAtLogin,
      normalized.startMinimized
    )
    return getLaunchAtLoginState(environment)
  }

  if (environment.platform === 'darwin') {
    environment.electronLoginItems.setLoginItemSettings({
      openAtLogin: normalized.openAtLogin
    })
    const after = environment.electronLoginItems.getLoginItemSettings()
    const effectiveOpenAtLogin = Boolean(after.openAtLogin)
    const effectiveStartMinimized = effectiveOpenAtLogin && normalized.startMinimized
    await writeMacStartMinimizedMarker(
      environment.userDataPath,
      effectiveStartMinimized,
      environment.fs
    )
    return {
      supported: true,
      canModify: true,
      unavailableReason: null,
      openAtLogin: effectiveOpenAtLogin,
      startMinimized: effectiveStartMinimized
    }
  }

  const desktopFilePath = resolveLinuxAutostartDesktopFilePath(environment.env, environment.homedir)
  if (!normalized.openAtLogin) {
    await environment.fs.rm(desktopFilePath, { force: true })
    return getLaunchAtLoginState(environment)
  }

  const execPath = resolveLinuxAutostartExecPath(environment.env, environment.execPath)
  const content = buildLinuxAutostartDesktopEntry(execPath, normalized.startMinimized)
  await atomicWriteFile(environment.fs, desktopFilePath, content, 0o644)
  return getLaunchAtLoginState(environment)
}

export async function shouldStartMainWindowMinimized(
  argv: readonly string[] = process.argv,
  environment: LaunchAtLoginEnvironment = createDefaultEnvironment()
): Promise<boolean> {
  if (argvRequestsStartMinimized(argv)) {
    return true
  }
  if (environment.platform === 'darwin' && environment.isPackaged) {
    try {
      const loginSettings = environment.electronLoginItems.getLoginItemSettings()
      if (loginSettings.wasOpenedAtLogin) {
        return await readMacStartMinimizedMarker(environment.userDataPath, environment.fs)
      }
    } catch {
      return false
    }
  }
  return false
}
