import { createHash } from 'node:crypto'
import { access, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, win32 as win32Path } from 'node:path'
import { app, shell } from 'electron'
import { CUSTOM_APP_ICON_ID, normalizeAppIconId } from '#shared/app-lifecycle/identity/app-icon'
import { getWindowsNotificationAppUserModelId } from '../../notifications/windows-notification-app-user-model-id'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { getCustomAppIconPath } from './custom-app-icon'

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
  pngFrames?: readonly Uint8Array[]
  shortcutPaths?: readonly string[]
  shortcutStore?: WindowsShortcutStore
}

type ResolveWindowsShortcutPathsOptions = {
  appDataDir?: string
  desktopDir?: string
  programDataDir?: string
  publicDir?: string
  shortcutName?: string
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
  const trimmed = filePath.trim()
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

export function resolveWindowsAppShortcutPaths(
  options: ResolveWindowsShortcutPathsOptions = {}
): string[] {
  const shortcutName = options.shortcutName ?? WINDOWS_SHORTCUT_FILE_NAME
  const appDataDir = options.appDataDir ?? safeGetAppPath('appData') ?? process.env.APPDATA
  const programDataDir =
    options.programDataDir ?? process.env.ProgramData ?? process.env.ALLUSERSPROFILE
  const desktopDir = options.desktopDir ?? safeGetAppPath('desktop')
  const publicDir = options.publicDir ?? process.env.PUBLIC

  const candidates: string[] = []
  if (appDataDir) {
    candidates.push(
      win32Path.join(appDataDir, 'Microsoft', 'Windows', 'Start Menu', 'Programs', shortcutName),
      win32Path.join(
        appDataDir,
        'Microsoft',
        'Internet Explorer',
        'Quick Launch',
        'User Pinned',
        'TaskBar',
        shortcutName
      )
    )
  }
  if (programDataDir) {
    candidates.push(
      win32Path.join(programDataDir, 'Microsoft', 'Windows', 'Start Menu', 'Programs', shortcutName)
    )
  }
  if (desktopDir) {
    candidates.push(win32Path.join(desktopDir, shortcutName))
  }
  if (publicDir) {
    candidates.push(win32Path.join(publicDir, 'Desktop', shortcutName))
  }

  const seen = new Set<string>()
  const unique: string[] = []
  for (const candidate of candidates) {
    const key = normalizeWindowsPath(candidate)
    if (key && !seen.has(key)) {
      seen.add(key)
      unique.push(candidate)
    }
  }
  return unique
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

async function hasMatchingIconFile(filePath: string, expectedBytes: number): Promise<boolean> {
  try {
    const info = await stat(filePath)
    return info.isFile() && info.size === expectedBytes
  } catch {
    return false
  }
}

async function writeWindowsIconFile(
  iconDir: string,
  icoBuffer: Buffer,
  generation: number
): Promise<{ fileName: string; filePath: string }> {
  const hash = createHash('sha256').update(icoBuffer).digest('hex').slice(0, 16)
  const fileName = `${WINDOWS_ICON_FILE_PREFIX}${hash}${WINDOWS_ICON_FILE_EXTENSION}`
  const filePath = join(iconDir, fileName)
  if (await hasMatchingIconFile(filePath, icoBuffer.byteLength)) {
    return { fileName, filePath }
  }
  await mkdir(iconDir, { recursive: true })
  const stagingPath = `${filePath}.${process.pid}.${generation}.tmp`
  try {
    await writeFile(stagingPath, icoBuffer)
    await rename(stagingPath, filePath)
  } catch (error) {
    await rm(stagingPath, { force: true }).catch(() => {})
    if (!(await hasMatchingIconFile(filePath, icoBuffer.byteLength))) {
      throw error
    }
  }
  return { fileName, filePath }
}

async function cleanupStaleWindowsIconFiles(
  iconDir: string,
  retainedLowerCaseNames: ReadonlySet<string>
): Promise<void> {
  let entries: string[]
  try {
    entries = await readdir(iconDir)
  } catch {
    return
  }
  for (const entry of entries) {
    if (
      retainedLowerCaseNames.has(entry.toLowerCase()) ||
      !entry.startsWith(WINDOWS_ICON_FILE_PREFIX) ||
      !entry.endsWith(WINDOWS_ICON_FILE_EXTENSION)
    ) {
      continue
    }
    await rm(join(iconDir, entry), { force: true }).catch(() => {})
  }
}

function matchesAppUserModelId(actual: string | undefined, expected: string): boolean {
  const normalizedExpected = expected.trim().toLowerCase()
  const normalizedActual = actual?.trim().toLowerCase()
  return normalizedExpected.length > 0 && normalizedActual === normalizedExpected
}

function isShortcutIconCurrent(
  details: Electron.ShortcutDetails,
  desiredIcon: string,
  exePath: string,
  isClassic: boolean
): boolean {
  if ((details.iconIndex ?? 0) !== 0) {
    return false
  }
  const currentIcon = details.icon?.trim() ?? ''
  if (isClassic) {
    return currentIcon.length === 0 || pathsEqualWindows(currentIcon, exePath)
  }
  return pathsEqualWindows(currentIcon, desiredIcon)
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

function retainExistingIconIfManaged(
  existingIcon: string | undefined,
  iconDir: string,
  retainedLowerCaseNames: Set<string>
): void {
  const trimmed = existingIcon?.trim()
  if (trimmed && pathsEqualWindows(win32Path.dirname(trimmed), iconDir)) {
    retainedLowerCaseNames.add(win32Path.basename(trimmed).toLowerCase())
  }
}

type SyncShortcutsParams = {
  appUserModelId: string
  desiredIcon: string
  exePath: string
  iconDir: string
  isClassic: boolean
  isCurrent: () => boolean
  retainedLowerCaseNames: Set<string>
  shortcutPaths: readonly string[]
  shortcutStore: WindowsShortcutStore
}

async function syncWindowsShortcuts({
  appUserModelId,
  desiredIcon,
  exePath,
  iconDir,
  isClassic,
  isCurrent,
  retainedLowerCaseNames,
  shortcutPaths,
  shortcutStore
}: SyncShortcutsParams): Promise<{ canCleanup: boolean }> {
  let hadReadFailure = false
  for (const shortcutPath of shortcutPaths) {
    if (!isCurrent()) {
      return { canCleanup: false }
    }
    if (!(await fileExists(shortcutPath))) {
      continue
    }
    let existing: Electron.ShortcutDetails
    try {
      existing = shortcutStore.readShortcutLink(shortcutPath)
    } catch (error) {
      hadReadFailure = true
      console.warn('[app-icon] failed to read Windows shortcut:', shortcutPath, error)
      continue
    }
    if (
      !pathsEqualWindows(existing.target, exePath) ||
      !matchesAppUserModelId(existing.appUserModelId, appUserModelId) ||
      isShortcutIconCurrent(existing, desiredIcon, exePath, isClassic)
    ) {
      retainExistingIconIfManaged(existing.icon, iconDir, retainedLowerCaseNames)
      continue
    }
    try {
      const updated = shortcutStore.writeShortcutLink(
        shortcutPath,
        'update',
        buildUpdatedShortcutDetails(existing, desiredIcon)
      )
      if (!updated) {
        retainExistingIconIfManaged(existing.icon, iconDir, retainedLowerCaseNames)
        console.warn('[app-icon] failed to update Windows shortcut icon:', shortcutPath)
      }
    } catch (error) {
      retainExistingIconIfManaged(existing.icon, iconDir, retainedLowerCaseNames)
      console.warn('[app-icon] failed to update Windows shortcut icon:', shortcutPath, error)
    }
  }
  return { canCleanup: !hadReadFailure }
}

function renderPngFrames(image: IconImageSource): Buffer[] {
  return WINDOWS_ICO_SIZES.map((size) =>
    image.resize({ width: size, height: size, quality: 'best' }).toPNG()
  )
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

/** Persists a content-hashed .ico in userData and syncs matching packaged Windows shortcuts. */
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
  const customIconPath =
    iconId === CUSTOM_APP_ICON_ID ? (options.customIconPath ?? getCustomAppIconPath()) : undefined
  const shortcutPaths = options.shortcutPaths ?? resolveWindowsAppShortcutPaths()
  const shortcutStore = options.shortcutStore ?? defaultShortcutStore
  const generation = ++windowsAppIconPersistenceGeneration
  const isCurrent = (): boolean => generation === windowsAppIconPersistenceGeneration

  return enqueueWindowsAppIconPersistence(async () => {
    if (!isCurrent()) {
      return
    }
    const useClassicIcon =
      iconId === 'classic' ||
      (iconId === CUSTOM_APP_ICON_ID && (!customIconPath || !(await fileExists(customIconPath))))
    if (!isCurrent()) {
      return
    }

    const retainedLowerCaseNames = new Set<string>()
    let desiredIcon = exePath

    if (!useClassicIcon) {
      const frames =
        options.pngFrames ?? (image && !image.isEmpty() ? renderPngFrames(image) : null)
      if (!frames || frames.length === 0) {
        return
      }
      const icoBuffer = encodePngsToIco(frames)
      if (!isCurrent()) {
        return
      }
      const { fileName, filePath } = await writeWindowsIconFile(iconDir, icoBuffer, generation)
      retainedLowerCaseNames.add(fileName.toLowerCase())
      desiredIcon = filePath
    }

    const { canCleanup } = await syncWindowsShortcuts({
      appUserModelId,
      desiredIcon,
      exePath,
      iconDir,
      isClassic: useClassicIcon,
      isCurrent,
      retainedLowerCaseNames,
      shortcutPaths,
      shortcutStore
    })

    if (!isCurrent() || !canCleanup) {
      return
    }
    await cleanupStaleWindowsIconFiles(iconDir, retainedLowerCaseNames)
  })
}
