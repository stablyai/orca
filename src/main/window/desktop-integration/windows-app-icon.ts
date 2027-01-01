import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join, win32 as win32Path } from 'node:path'
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { app, shell } from 'electron'
import watercolorIco from '../../../../resources/app-icons/orca-watercolor.ico?asset'
import blueIco from '../../../../resources/app-icons/orca-blue.ico?asset'
import { CUSTOM_APP_ICON_ID, normalizeAppIconId } from '#shared/app-lifecycle/identity/app-icon'
import { getWindowsNotificationAppUserModelId } from '../../notifications/windows-notification-app-user-model-id'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { getCustomAppIconPath, getCustomAppIconRevision } from './custom-app-icon'

const BUILT_IN_ICO_PATHS = { watercolor: watercolorIco, blue: blueIco }
const WINDOWS_ICO_SIZES: readonly number[] = [256, 128, 64, 48, 32, 16]
const WINDOWS_ICON_FILE_PREFIX = 'windows-icon-'
const WINDOWS_ICON_FILE_EXTENSION = '.ico'
const WINDOWS_SHORTCUT_FILE_NAME = 'Orca.lnk'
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
    win32Path.join(microsoftDir, 'Windows', 'Start Menu', 'Programs', WINDOWS_SHORTCUT_FILE_NAME),
    win32Path.join(
      microsoftDir,
      'Internet Explorer',
      'Quick Launch',
      'User Pinned',
      'TaskBar',
      WINDOWS_SHORTCUT_FILE_NAME
    )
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
  const stagingPath = `${filePath}.${process.pid}.tmp`
  try {
    await writeFile(stagingPath, ico)
    await rename(stagingPath, filePath)
  } catch (error) {
    await rm(stagingPath, { force: true }).catch(() => {})
    if (!(await isNonEmptyFile(filePath))) {
      throw error
    }
  }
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
  if (!icon) {
    return true
  }
  return (
    (pathsEqualWindows(icon, exePath) && (details.iconIndex ?? 0) === 0) ||
    pathsEqualWindows(win32Path.dirname(icon), iconDir)
  )
}

function isShortcutIconCurrent(
  details: Electron.ShortcutDetails,
  desiredIcon: string,
  exePath: string
): boolean {
  if ((details.iconIndex ?? 0) !== 0) {
    return false
  }
  const icon = details.icon?.trim()
  return desiredIcon === exePath
    ? !icon || pathsEqualWindows(icon, exePath)
    : pathsEqualWindows(icon, desiredIcon)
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

// readShortcutLink blocks on COM; the shell stores icon paths as UTF-16LE, so the bytes rule out most links.
function mayNeedIconUpdate(link: Buffer, desiredIcon: string, exePath: string): boolean {
  return desiredIcon === exePath
    ? includesUtf16LeAsciiIgnoreCase(link, WINDOWS_ICON_FILE_PREFIX)
    : !includesUtf16LeAsciiIgnoreCase(link, basename(desiredIcon))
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

async function syncWindowsShortcuts({
  appUserModelId,
  desiredIcon,
  exePath,
  iconDir,
  isCurrent,
  shortcutPaths,
  shortcutStore
}: SyncShortcutsParams): Promise<void> {
  for (const shortcutPath of shortcutPaths) {
    const link = await readFile(shortcutPath).catch(() => null)
    if (!isCurrent()) {
      return
    }
    if (!link || !mayNeedIconUpdate(link, desiredIcon, exePath)) {
      continue
    }
    try {
      const existing = shortcutStore.readShortcutLink(shortcutPath)
      if (
        !pathsEqualWindows(existing.target, exePath) ||
        !matchesAppUserModelId(existing.appUserModelId, appUserModelId) ||
        !isOrcaManagedShortcutIcon(existing, exePath, iconDir) ||
        isShortcutIconCurrent(existing, desiredIcon, exePath)
      ) {
        continue
      }
      // Only the icon: 'update' keeps other fields, and reads truncate long ones.
      const updated = shortcutStore.writeShortcutLink(shortcutPath, 'update', {
        target: existing.target,
        icon: desiredIcon,
        iconIndex: 0
      })
      if (!updated) {
        console.warn('[app-icon] failed to update Windows shortcut icon:', shortcutPath)
      }
    } catch (error) {
      console.warn('[app-icon] failed to update Windows shortcut icon:', shortcutPath, error)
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
      return exePath
    }
    if (iconId !== CUSTOM_APP_ICON_ID) {
      const ico = await readFile(BUILT_IN_ICO_PATHS[iconId])
      const hash = createHash('sha256').update(ico).digest('hex').slice(0, 16)
      return ensureWindowsIconFile(iconDir, hash, async () => ico)
    }
    const source = await stat(options.customIconPath ?? getCustomAppIconPath()).catch(() => null)
    if (!source) {
      return exePath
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
