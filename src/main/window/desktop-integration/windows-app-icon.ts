import { mkdir, readFile, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, win32 as win32Path } from 'node:path'
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { app, shell } from 'electron'
import type * as WindowsNotifications from '@orca/windows-notifications'
import classicIco from '../../../../resources/build/icon.ico?asset'
import watercolorIco from '../../../../resources/app-icons/orca-watercolor.ico?asset'
import blueIco from '../../../../resources/app-icons/orca-blue.ico?asset'
import { CUSTOM_APP_ICON_ID, normalizeAppIconId } from '#shared/app-lifecycle/identity/app-icon'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { getWindowsNotificationAppUserModelId } from '../../notifications/windows-notification-app-user-model-id'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { getCustomAppIconPath, getCustomAppIconRevision } from './custom-app-icon'
import {
  hasPinnedStartIcon,
  managedStartPath,
  replaceShortcutIcon,
  resolveStartIcon,
  START_ICON_NAME,
  writeIconFile
} from './windows-shortcut-icon-files'

const BUILT_IN_ICO_PATHS = { watercolor: watercolorIco, blue: blueIco }
const WINDOWS_ICO_SIZES: readonly number[] = [256, 128, 64, 48, 32, 16]
const WINDOWS_ICON_FILE_PREFIX = 'windows-icon-'
const WINDOWS_ICON_FILE_EXTENSION = '.ico'
const WINDOWS_SHORTCUT_FILE_NAME = 'Orca.lnk'
const SHORTCUT_ICON_NAME = 'windows-icon-taskbar.ico'
const PIN_REFRESH_TIMEOUT_MS = 2000
const VERSIONED_ICON_NAME = /^windows-icon-(?:[0-9a-f]{16}|custom-\d+(?:\.\d+)?-\d+)\.ico$/i
const ICO_HEADER_BYTES = 6
const ICO_DIRECTORY_ENTRY_BYTES = 16
const ICO_TYPE_ICON = 1
const ICO_COLOR_PLANES = 1
const ICO_BITS_PER_PIXEL = 32
const ICO_MAX_DIMENSION = 256

type PngEncodableImage = {
  toPNG: () => Buffer
}

type IconImageSource = {
  isEmpty: () => boolean
  resize: (options: { width: number; height: number; quality: 'best' }) => PngEncodableImage
}

type WindowsShortcutStore = {
  refreshPinnedIcon?: typeof WindowsNotifications.refreshPinnedIcon
  readShortcutLink: (shortcutPath: string) => Electron.ShortcutDetails
  writeShortcutLink: (
    shortcutPath: string,
    operation: 'create' | 'update' | 'replace',
    options: Electron.ShortcutDetails
  ) => boolean
}

type PersistWindowsAppIconOptions = {
  appUserModelId?: string
  customIconPath?: string
  exePath?: string
  iconDir?: string
  isDevApp?: boolean
  platform?: NodeJS.Platform
  shortcutPaths?: readonly string[]
  shortcutStore?: WindowsShortcutStore
}

type IcoFrame = {
  png: Buffer
  size: number
}

const defaultShortcutStore: WindowsShortcutStore = {
  refreshPinnedIcon: (shortcut, icon, mode) => {
    const native: typeof WindowsNotifications = createRequire(__filename)(
      '@orca/windows-notifications'
    )
    return native.refreshPinnedIcon(shortcut, icon, mode)
  },
  readShortcutLink: (shortcutPath) => shell.readShortcutLink(shortcutPath),
  writeShortcutLink: (shortcutPath, operation, options) =>
    shell.writeShortcutLink(shortcutPath, operation, options)
}

let windowsAppIconPersistenceGeneration = 0
let windowsAppIconPersistenceQueue: Promise<void> = Promise.resolve()

/** Encodes square PNG frames of at most 256px into a PNG-in-ICO container accepted by Windows Shell. */
function encodePngsToIco(frames: readonly IcoFrame[]): Buffer {
  const directory = Buffer.alloc(ICO_HEADER_BYTES + frames.length * ICO_DIRECTORY_ENTRY_BYTES)
  directory.writeUInt16LE(ICO_TYPE_ICON, 2)
  directory.writeUInt16LE(frames.length, 4)

  let imageOffset = directory.byteLength
  for (const [index, { png, size }] of frames.entries()) {
    const entryOffset = ICO_HEADER_BYTES + index * ICO_DIRECTORY_ENTRY_BYTES
    const storedSize = size === ICO_MAX_DIMENSION ? 0 : size
    directory.writeUInt8(storedSize, entryOffset)
    directory.writeUInt8(storedSize, entryOffset + 1)
    directory.writeUInt16LE(ICO_COLOR_PLANES, entryOffset + 4)
    directory.writeUInt16LE(ICO_BITS_PER_PIXEL, entryOffset + 6)
    directory.writeUInt32LE(png.byteLength, entryOffset + 8)
    directory.writeUInt32LE(imageOffset, entryOffset + 12)
    imageOffset += png.byteLength
  }
  return Buffer.concat([directory, ...frames.map(({ png }) => png)])
}

function normalizeWindowsPath(filePath: string): string {
  // Explorer may store icon locations with variables such as %APPDATA%.
  const trimmed = filePath
    .trim()
    .replace(/%([^%]+)%/g, (token, name: string) => process.env[name] ?? token)
  if (!trimmed) {
    return ''
  }
  const withoutLongPrefix = /^\\\\\?\\[a-zA-Z]:[\\/]/.test(trimmed) ? trimmed.slice(4) : trimmed
  const normalized = win32Path.normalize(withoutLongPrefix)
  const withoutTrailingSlash =
    normalized.length > 1 && !/^[a-zA-Z]:\\$/.test(normalized)
      ? normalized.replace(/\\+$/, '')
      : normalized
  return withoutTrailingSlash.toLowerCase()
}

function pathsEqualWindows(left: string | undefined, right: string | undefined): boolean {
  if (!left || !right) {
    return false
  }
  const normalizedLeft = normalizeWindowsPath(left)
  return normalizedLeft.length > 0 && normalizedLeft === normalizeWindowsPath(right)
}

function safeGetAppPath(name: 'appData' | 'exe'): string | undefined {
  try {
    return app.getPath(name)
  } catch {
    return undefined
  }
}

/** Only links in this user's AppData: a shared or synced (OneDrive) Desktop link would point others at an .ico they do not have. */
function resolveWindowsAppShortcutPaths(): string[] {
  const appDataDir = safeGetAppPath('appData')
  if (!appDataDir) {
    return []
  }
  const microsoftDir = win32Path.join(appDataDir, 'Microsoft')
  return [
    // Let Explorer resolve the pin to its stable resource before updating the Start menu.
    win32Path.join(
      microsoftDir,
      'Internet Explorer',
      'Quick Launch',
      'User Pinned',
      'TaskBar',
      WINDOWS_SHORTCUT_FILE_NAME
    ),
    win32Path.join(microsoftDir, 'Windows', 'Start Menu', 'Programs', WINDOWS_SHORTCUT_FILE_NAME)
  ]
}

async function isNonEmptyFile(filePath: string): Promise<boolean> {
  const info = await stat(filePath).catch(() => null)
  return info !== null && info.isFile() && info.size > 0
}

// Never pruned: renamed or copied shortcuts can still point at an older icon file.
async function ensureWindowsIconFile(
  iconDir: string,
  iconKey: string,
  createIco: () => Promise<Buffer | null>
): Promise<string | null> {
  const filePath = join(
    iconDir,
    `${WINDOWS_ICON_FILE_PREFIX}${iconKey}${WINDOWS_ICON_FILE_EXTENSION}`
  )
  if (await isNonEmptyFile(filePath)) {
    return filePath
  }
  const ico = await createIco()
  if (!ico) {
    return null
  }
  await mkdir(iconDir, { recursive: true })
  await writeIconFile(filePath, ico)
  return filePath
}

function matchesAppUserModelId(actual: string | undefined, expected: string): boolean {
  const normalizedExpected = expected.trim().toLowerCase()
  const normalizedActual = actual?.trim().toLowerCase()
  return normalizedExpected.length > 0 && normalizedActual === normalizedExpected
}

function isOrcaManagedShortcutIcon(
  details: Electron.ShortcutDetails,
  exePath: string,
  iconDir: string
): boolean {
  const icon = details.icon?.trim()
  if ((details.iconIndex ?? 0) !== 0) {
    return false
  }
  if (!icon || pathsEqualWindows(icon, exePath)) {
    return true
  }
  const filename = win32Path.basename(icon).toLowerCase()
  return (
    (filename === SHORTCUT_ICON_NAME ||
      START_ICON_NAME.test(filename) ||
      VERSIONED_ICON_NAME.test(filename)) &&
    pathsEqualWindows(win32Path.dirname(icon), iconDir)
  )
}

function lowerAsciiCodeUnit(code: number): number {
  return code >= 0x41 && code <= 0x5a ? code + 0x20 : code
}

// Not includes(text, 0, 'utf16le'): that only matches at even offsets and is case-sensitive.
function includesUtf16LeAsciiIgnoreCase(link: Buffer, text: string): boolean {
  const byteLength = text.length * 2
  if (byteLength === 0 || link.byteLength < byteLength) {
    return false
  }
  const maxOffset = link.byteLength - byteLength
  for (let offset = 0; offset <= maxOffset; offset++) {
    let matched = true
    for (let index = 0; index < text.length; index++) {
      const actual = lowerAsciiCodeUnit(link.readUInt16LE(offset + index * 2))
      if (actual !== lowerAsciiCodeUnit(text.charCodeAt(index))) {
        matched = false
        break
      }
    }
    if (matched) {
      return true
    }
  }
  return false
}

function isPin(path: string): boolean {
  return win32Path.basename(win32Path.dirname(path)).toLowerCase() === 'taskbar'
}

type SyncShortcutsParams = {
  appUserModelId: string
  desiredIcon: string
  exePath: string
  iconDir: string
  isCurrent: () => boolean
  shortcutPaths: readonly string[]
  shortcutStore: WindowsShortcutStore
}

let pinRefreshInFlight = false
let reloadedPin: string | undefined

async function notifyShortcut(
  store: WindowsShortcutStore,
  shortcut: string,
  icon: string,
  mode: 'previous' | 'current' | 'reloadPin'
): Promise<boolean> {
  try {
    // A timeout frees the queue, but cannot cancel a Shell call on the native worker.
    if (!pinRefreshInFlight && store.refreshPinnedIcon) {
      const pending = store.refreshPinnedIcon(shortcut, icon, mode)
      pinRefreshInFlight = true
      const result = pending.finally(() => {
        pinRefreshInFlight = false
      })
      if (await withTimeout(result, PIN_REFRESH_TIMEOUT_MS, false)) {
        return true
      }
    }
    console.warn(
      '[app-icon] Windows shortcut refresh unavailable or timed out; will retry on next sync'
    )
  } catch (error) {
    console.warn(
      '[app-icon] failed to refresh Windows shortcut icon; will retry on next sync:',
      error
    )
  }
  return false
}

async function syncWindowsShortcuts({
  appUserModelId,
  desiredIcon,
  exePath,
  iconDir,
  isCurrent,
  shortcutPaths,
  shortcutStore
}: SyncShortcutsParams): Promise<void> {
  const defaultPinIcon = join(iconDir, SHORTCUT_ICON_NAME)
  const hadStableIcon = await isNonEmptyFile(defaultPinIcon)
  const classicWithoutStableIcon = desiredIcon === classicIco && !hadStableIcon
  const links = await Promise.all(shortcutPaths.map((path) => readFile(path).catch(() => null)))
  // An installer can reset both links after a failed write to a pin inherited from Start.
  const recoverInheritedPin =
    classicWithoutStableIcon &&
    links.some((link, index) => link && isPin(shortcutPaths[index])) &&
    (await hasPinnedStartIcon(iconDir))
  if (
    !isCurrent() ||
    (classicWithoutStableIcon &&
      !recoverInheritedPin &&
      !links.some((link) => link && includesUtf16LeAsciiIgnoreCase(link, WINDOWS_ICON_FILE_PREFIX)))
  ) {
    return
  }

  const readManaged = (path: string) => {
    const details = shortcutStore.readShortcutLink(path)
    return pathsEqualWindows(details.target, exePath) &&
      matchesAppUserModelId(details.appUserModelId, appUserModelId) &&
      isOrcaManagedShortcutIcon(details, exePath, iconDir)
      ? details
      : null
  }
  const managed: { path: string; icon?: string }[] = []
  for (const [index, path] of shortcutPaths.entries()) {
    if (!links[index]) {
      continue
    }
    try {
      const details = readManaged(path)
      if (details) {
        managed.push({ path, icon: details.icon })
      }
    } catch (error) {
      console.warn('[app-icon] failed to read Windows shortcut:', path, error)
    }
  }
  const pin = managed.find(({ path }) => isPin(path))
  if (
    !managed.length ||
    (classicWithoutStableIcon &&
      !(pin && recoverInheritedPin) &&
      managed.every(({ icon }) => !icon || pathsEqualWindows(icon, exePath)))
  ) {
    return
  }

  const bytes = await readFile(desiredIcon)
  // Windows copies Start's resource path when pinning. Keep updating that exact file.
  const pinIcon = managedStartPath(pin?.icon, iconDir) ?? defaultPinIcon
  if (pin && !(await replaceShortcutIcon(pinIcon, bytes, isCurrent))) {
    return
  }

  for (const { path, icon } of managed) {
    if (!isCurrent()) {
      return
    }
    try {
      const pinned = isPin(path)
      const resource = pinned
        ? pinIcon
        : await resolveStartIcon(iconDir, bytes, icon, pinIcon, isCurrent)
      if (!resource || !isCurrent()) {
        return
      }
      if (!pathsEqualWindows(icon, resource)) {
        if (hadStableIcon && pinned) {
          // An installer can reset the link while Explorer still uses our previous resource.
          await notifyShortcut(shortcutStore, path, resource, 'previous')
        }
        if (!isCurrent()) {
          return
        }
        const latest = readManaged(path)
        if (!latest) {
          continue
        }
        if (pinned) {
          reloadedPin = undefined
        }
        if (
          !pathsEqualWindows(latest.icon, resource) &&
          !shortcutStore.writeShortcutLink(path, 'update', {
            target: latest.target,
            icon: resource,
            iconIndex: 0
          })
        ) {
          console.warn('[app-icon] failed to update Windows shortcut icon:', path)
          continue
        }
      }
      // A previous run may have saved the migrated link while the bridge was unavailable.
      const reload = pinned && resource === defaultPinIcon && reloadedPin !== path
      const notified = await notifyShortcut(
        shortcutStore,
        path,
        resource,
        reload ? 'reloadPin' : 'current'
      )
      if (reload && notified) {
        reloadedPin = path
      }
    } catch (error) {
      console.warn('[app-icon] failed to update Windows shortcut icon:', path, error)
    }
  }
}

async function renderIco(image: IconImageSource, isCurrent: () => boolean): Promise<Buffer | null> {
  const frames: IcoFrame[] = []
  for (const size of WINDOWS_ICO_SIZES) {
    // Resizing and PNG encoding block the main process, so other work runs between sizes.
    await yieldToEventLoop()
    if (!isCurrent()) {
      return null
    }
    const png = image.resize({ width: size, height: size, quality: 'best' }).toPNG()
    frames.push({ png, size })
  }
  return encodePngsToIco(frames)
}

function enqueueWindowsAppIconPersistence(work: () => Promise<void>): Promise<void> {
  const next = windowsAppIconPersistenceQueue
    .catch(() => {})
    .then(work)
    .catch((error) => {
      console.warn('[app-icon] failed to persist Windows app icon:', error)
    })
  windowsAppIconPersistenceQueue = next
  return next
}

/** Persists the icon as an .ico in userData and syncs matching packaged Windows shortcuts. */
export function persistWindowsAppIcon(
  value: unknown,
  image?: IconImageSource,
  options: PersistWindowsAppIconOptions = {}
): Promise<void> {
  const platform = options.platform ?? process.platform
  const isDevApp = options.isDevApp ?? !app.isPackaged
  if (platform !== 'win32' || isDevApp) {
    return Promise.resolve()
  }
  const exePath = options.exePath ?? safeGetAppPath('exe')
  const appUserModelId = options.appUserModelId ?? getWindowsNotificationAppUserModelId()
  if (!exePath || !appUserModelId) {
    return Promise.resolve()
  }

  const iconId = normalizeAppIconId(value)
  const iconDir = options.iconDir ?? join(getCanonicalUserDataPath(), 'app-icon')
  const shortcutPaths = options.shortcutPaths ?? resolveWindowsAppShortcutPaths()
  const shortcutStore = options.shortcutStore ?? defaultShortcutStore
  const generation = ++windowsAppIconPersistenceGeneration
  const customIconRevision = getCustomAppIconRevision()
  const isCurrent = (): boolean => generation === windowsAppIconPersistenceGeneration

  const resolveDesiredIcon = async (): Promise<string | null> => {
    if (iconId === 'classic') {
      return classicIco
    }
    if (iconId !== CUSTOM_APP_ICON_ID) {
      return BUILT_IN_ICO_PATHS[iconId]
    }
    const source = await stat(options.customIconPath ?? getCustomAppIconPath()).catch(() => null)
    if (!source) {
      return classicIco
    }
    if (!image || image.isEmpty()) {
      return null
    }
    // A replaced import must not be stored under the new file's key with the old image.
    return ensureWindowsIconFile(iconDir, `custom-${source.mtimeMs}-${source.size}`, () =>
      renderIco(image, () => isCurrent() && customIconRevision === getCustomAppIconRevision())
    )
  }

  return enqueueWindowsAppIconPersistence(async () => {
    if (!isCurrent()) {
      return
    }
    const desiredIcon = await resolveDesiredIcon()
    if (!desiredIcon || !isCurrent()) {
      return
    }
    await syncWindowsShortcuts({
      appUserModelId,
      desiredIcon,
      exePath,
      iconDir,
      isCurrent,
      shortcutPaths,
      shortcutStore
    })
  })
}
