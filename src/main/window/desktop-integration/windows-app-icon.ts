import { createHash } from 'node:crypto'
import { access, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, win32 as win32Path } from 'node:path'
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
const ICO_MAX_ENTRY_COUNT = 0xffff
const PNG_MIN_HEADER_BYTES = 24
const PNG_SIGNATURE: readonly number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const PNG_IHDR_LENGTH = 13
const PNG_IHDR_TYPE = 0x49484452

type PngEncodableImage = {
  toPNG: () => Buffer
}

type IconImageSource = {
  isEmpty: () => boolean
  resize: (options: { width: number; height: number; quality: 'best' }) => PngEncodableImage
}

export type WindowsShortcutStore = {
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

type ParsedPngFrame = {
  bytes: Uint8Array
  height: number
  width: number
}

const defaultShortcutStore: WindowsShortcutStore = {
  readShortcutLink: (shortcutPath) => shell.readShortcutLink(shortcutPath),
  writeShortcutLink: (shortcutPath, operation, options) =>
    shell.writeShortcutLink(shortcutPath, operation, options)
}

let windowsAppIconPersistenceGeneration = 0
let windowsAppIconPersistenceQueue: Promise<void> = Promise.resolve()

function readPngFrameDimensions(frame: Uint8Array): ParsedPngFrame {
  if (frame.byteLength < PNG_MIN_HEADER_BYTES || frame.byteLength > 0xffffffff) {
    throw new Error('Windows ICO PNG frame size is out of range')
  }
  for (let index = 0; index < PNG_SIGNATURE.length; index++) {
    if (frame[index] !== PNG_SIGNATURE[index]) {
      throw new Error('Windows ICO frame does not start with a PNG signature')
    }
  }
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
  const ihdrLength = view.getUint32(8, false)
  const ihdrType = view.getUint32(12, false)
  if (ihdrLength !== PNG_IHDR_LENGTH || ihdrType !== PNG_IHDR_TYPE) {
    throw new Error('Windows ICO PNG frame is missing a valid IHDR chunk')
  }
  const width = view.getUint32(16, false)
  const height = view.getUint32(20, false)
  if (width < 1 || width > ICO_MAX_DIMENSION || height < 1 || height > ICO_MAX_DIMENSION) {
    throw new Error(`Windows ICO PNG frame dimensions ${width}x${height} exceed 256x256`)
  }
  return { bytes: frame, width, height }
}

/** Encodes 1..256px PNG frames into a standard PNG-in-ICO container accepted by Windows Shell. */
export function encodePngsToIco(pngFrames: readonly Uint8Array[]): Buffer {
  if (pngFrames.length === 0 || pngFrames.length > ICO_MAX_ENTRY_COUNT) {
    throw new Error(`Windows ICO requires 1..${ICO_MAX_ENTRY_COUNT} PNG frames`)
  }
  const parsedFrames = pngFrames.map(readPngFrameDimensions)
  const payloadOffset = ICO_HEADER_BYTES + parsedFrames.length * ICO_DIRECTORY_ENTRY_BYTES
  let totalBytes = payloadOffset
  for (const frame of parsedFrames) {
    totalBytes += frame.bytes.byteLength
  }
  if (totalBytes > 0xffffffff) {
    throw new Error('Windows ICO payload exceeds 32-bit offset limit')
  }

  const output = Buffer.alloc(totalBytes)
  output.writeUInt16LE(0, 0)
  output.writeUInt16LE(ICO_TYPE_ICON, 2)
  output.writeUInt16LE(parsedFrames.length, 4)

  let imageOffset = payloadOffset
  for (const [index, frame] of parsedFrames.entries()) {
    const entryOffset = ICO_HEADER_BYTES + index * ICO_DIRECTORY_ENTRY_BYTES
    output[entryOffset] = frame.width === ICO_MAX_DIMENSION ? 0 : frame.width
    output[entryOffset + 1] = frame.height === ICO_MAX_DIMENSION ? 0 : frame.height
    output[entryOffset + 2] = 0
    output[entryOffset + 3] = 0
    output.writeUInt16LE(ICO_COLOR_PLANES, entryOffset + 4)
    output.writeUInt16LE(ICO_BITS_PER_PIXEL, entryOffset + 6)
    output.writeUInt32LE(frame.bytes.byteLength, entryOffset + 8)
    output.writeUInt32LE(imageOffset, entryOffset + 12)
    output.set(frame.bytes, imageOffset)
    imageOffset += frame.bytes.byteLength
  }
  return output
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

function safeGetAppPath(name: 'appData' | 'desktop' | 'exe'): string | undefined {
  try {
    return app.getPath(name)
  } catch {
    return undefined
  }
}

/** Per-user shortcuts only: an .ico in this user's AppData is unreadable to others sharing a link. */
function resolveWindowsAppShortcutPaths(): string[] {
  const appDataDir = safeGetAppPath('appData')
  const desktopDir = safeGetAppPath('desktop')
  const paths: string[] = []
  if (appDataDir) {
    const microsoftDir = win32Path.join(appDataDir, 'Microsoft')
    paths.push(
      win32Path.join(microsoftDir, 'Windows', 'Start Menu', 'Programs', WINDOWS_SHORTCUT_FILE_NAME),
      win32Path.join(
        microsoftDir,
        'Internet Explorer',
        'Quick Launch',
        'User Pinned',
        'TaskBar',
        WINDOWS_SHORTCUT_FILE_NAME
      )
    )
  }
  if (desktopDir) {
    paths.push(win32Path.join(desktopDir, WINDOWS_SHORTCUT_FILE_NAME))
  }
  return paths
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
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
  // A shortcut without its own icon shows the executable's.
  return (
    pathsEqualWindows(details.icon?.trim() || exePath, desiredIcon) &&
    (details.iconIndex ?? 0) === 0
  )
}

function buildUpdatedShortcutDetails(
  existing: Electron.ShortcutDetails,
  desiredIcon: string
): Electron.ShortcutDetails {
  const updated: Electron.ShortcutDetails = {
    ...existing,
    icon: desiredIcon,
    iconIndex: 0
  }
  // Empty string fails CLSIDFromString inside Chromium's shortcut writer.
  if (!updated.toastActivatorClsid) {
    delete updated.toastActivatorClsid
  }
  return updated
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
    const exists = await fileExists(shortcutPath)
    if (!isCurrent()) {
      return
    }
    if (!exists) {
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
      const updated = shortcutStore.writeShortcutLink(
        shortcutPath,
        'update',
        buildUpdatedShortcutDetails(existing, desiredIcon)
      )
      if (!updated) {
        console.warn('[app-icon] failed to update Windows shortcut icon:', shortcutPath)
      }
    } catch (error) {
      console.warn('[app-icon] failed to update Windows shortcut icon:', shortcutPath, error)
    }
  }
}

async function renderIco(image: IconImageSource, isCurrent: () => boolean): Promise<Buffer | null> {
  const frames: Buffer[] = []
  for (const size of WINDOWS_ICO_SIZES) {
    // Resizing and PNG encoding block the main process, so other work runs between sizes.
    await yieldToEventLoop()
    if (!isCurrent()) {
      return null
    }
    frames.push(image.resize({ width: size, height: size, quality: 'best' }).toPNG())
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
