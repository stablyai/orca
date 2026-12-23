import type { FirefoxDiscoveryFs } from './firefox-profile-discovery'
import { createHash } from 'node:crypto'
import { join, posix, win32 } from 'node:path'

export const MAX_PROFILES_INI_BYTES = 1024 * 1024

const MAX_PROFILE_NAME_LENGTH = 1024
const CUSTOM_PROFILE_ID_RE = /^custom-[0-9a-f]{16}$/

export type FirefoxInstallLocation = {
  iniDir: string
  profilesRoot: string
  isPrimary: boolean
}

export type FirefoxIniProfile = {
  name?: string
  // Resolved absolute profile folder; stays in main process.
  folder: string
  isDefault: boolean
}

type ProfileSectionDraft = {
  name?: string
  path?: string
  isRelative?: string
  isDefault: boolean
}

function isWin32Platform(platform: NodeJS.Platform): boolean {
  return platform === 'win32'
}

function hasParentTraversalSegment(rawPath: string, isWin32: boolean): boolean {
  const segments = isWin32 ? rawPath.split(/[/\\]/) : rawPath.split('/')
  return segments.includes('..')
}

function isWindowsUncPath(rawPath: string): boolean {
  if (!rawPath.startsWith('\\\\') && !rawPath.startsWith('//')) {
    return false
  }
  const rest = rawPath.slice(2)
  const sepIdx = rest.search(/[/\\]/)
  if (sepIdx <= 0) {
    return false
  }
  const server = rest.slice(0, sepIdx)
  // Reject Win32 device namespaces (\\.\, \\?\) and dot segments.
  if (server === '.' || server === '..' || server === '?') {
    return false
  }
  const sharePart = rest.slice(sepIdx + 1)
  const shareEnd = sharePart.search(/[/\\]/)
  const share = shareEnd === -1 ? sharePart : sharePart.slice(0, shareEnd)
  return share.length > 0
}

function isTrueAbsolutePath(rawPath: string, isWin32: boolean): boolean {
  if (isWin32) {
    return /^[A-Za-z]:[/\\]/.test(rawPath) || isWindowsUncPath(rawPath)
  }
  return rawPath.startsWith('/')
}

function resolveFirefoxProfilePath(
  rawPath: string,
  isRelative: boolean,
  iniDir: string,
  platform: NodeJS.Platform
): string | null {
  if (!rawPath || rawPath.includes('\0')) {
    return null
  }
  const isWin32 = isWin32Platform(platform)
  if (hasParentTraversalSegment(rawPath, isWin32)) {
    return null
  }
  const pathApi = isWin32 ? win32 : posix
  if (isRelative) {
    if (isTrueAbsolutePath(rawPath, isWin32)) {
      return null
    }
    if (isWin32 && (/^[/\\]/.test(rawPath) || /^[A-Za-z]:/.test(rawPath))) {
      return null
    }
    const base = pathApi.resolve(iniDir)
    const resolved = pathApi.resolve(base, rawPath)
    const rel = pathApi.relative(base, resolved)
    if (
      !rel ||
      rel === '.' ||
      rel === '..' ||
      rel.startsWith(`..${pathApi.sep}`) ||
      pathApi.isAbsolute(rel)
    ) {
      return null
    }
    return resolved
  }
  if (!isTrueAbsolutePath(rawPath, isWin32)) {
    return null
  }
  const resolved = pathApi.resolve(rawPath)
  // Reject filesystem roots (/, C:\, \\server\share\).
  if (pathApi.dirname(resolved) === resolved) {
    return null
  }
  return resolved
}

export function firefoxLabelKey(name: string): string {
  return name
    .replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]/gu, '')
    .normalize('NFKC')
    .replace(/\s+/gu, ' ')
    .trim()
}

export function firefoxDisplayLabel(value: string): string {
  return value.replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/gu, '�')
}

export function parseFirefoxProfilesIni(
  text: string,
  iniDir: string,
  platform: NodeJS.Platform = process.platform
): FirefoxIniProfile[] {
  if (!text || text.includes('\0')) {
    return []
  }
  const normalized = text.startsWith('\uFEFF') ? text.slice(1) : text
  const profileSections: ProfileSectionDraft[] = []
  let inSection = false
  let currentProfile: ProfileSectionDraft | null = null

  const flushDraft = (): void => {
    if (currentProfile && currentProfile.path && currentProfile.isRelative !== undefined) {
      profileSections.push(currentProfile)
    }
  }

  // Validate the complete document before returning entries so malformed files yield nothing.
  for (const rawLine of normalized.split(/\r\n|\n|\r/)) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith(';') || line.startsWith('#')) {
      continue
    }
    if (line.startsWith('[')) {
      if (!line.endsWith(']')) {
        return []
      }
      const sectionName = line.slice(1, -1).trim()
      if (sectionName.length === 0 || sectionName.includes('[') || sectionName.includes(']')) {
        return []
      }
      flushDraft()
      inSection = true
      currentProfile = /^Profile\d+$/i.test(sectionName) ? { isDefault: false } : null
      continue
    }
    if (!inSection) {
      return []
    }
    const eq = line.indexOf('=')
    if (eq <= 0) {
      return []
    }
    const key = line.slice(0, eq).trim().toLowerCase()
    if (key.length === 0) {
      return []
    }
    if (currentProfile) {
      const value = line.slice(eq + 1).trim()
      if (key === 'path') {
        currentProfile.path = value
      } else if (key === 'isrelative') {
        currentProfile.isRelative = value
      } else if (key === 'name') {
        // Registered names also reach approval prompts and terminal output.
        currentProfile.name =
          value.length <= MAX_PROFILE_NAME_LENGTH &&
          firefoxDisplayLabel(value) === value &&
          firefoxLabelKey(value)
            ? value
            : undefined
      } else if (key === 'default') {
        currentProfile.isDefault = value === '1'
      }
    }
  }
  flushDraft()

  const profiles: FirefoxIniProfile[] = []
  for (const section of profileSections) {
    if (!section.path || (section.isRelative !== '0' && section.isRelative !== '1')) {
      continue
    }
    const folder = resolveFirefoxProfilePath(
      section.path,
      section.isRelative === '1',
      iniDir,
      platform
    )
    if (!folder) {
      continue
    }
    profiles.push({
      name: section.name || undefined,
      folder,
      isDefault: section.isDefault
    })
  }
  return profiles
}

export async function readProfilesIniFromDir(
  iniDir: string,
  fsApi: FirefoxDiscoveryFs
): Promise<FirefoxIniProfile[]> {
  const iniPath = join(iniDir, 'profiles.ini')
  const stat = await fsApi.statPath(iniPath)
  if (!stat || !stat.isFile() || stat.size > BigInt(MAX_PROFILES_INI_BYTES)) {
    return []
  }
  try {
    return parseFirefoxProfilesIni(await fsApi.readUtf8(iniPath), iniDir)
  } catch {
    return []
  }
}

export function firefoxProfileFolderKey(
  folder: string,
  platform: NodeJS.Platform = process.platform
): string {
  const isWin32 = isWin32Platform(platform)
  const resolved = (isWin32 ? win32 : posix).resolve(folder)
  return isWin32 ? resolved.toLowerCase() : resolved
}

export function isFirefoxCustomProfileId(id: string): boolean {
  return CUSTOM_PROFILE_ID_RE.test(id)
}

export function firefoxCustomProfileId(
  canonicalFolder: string,
  platform: NodeJS.Platform = process.platform
): string {
  const digest = createHash('sha256')
    .update(firefoxProfileFolderKey(canonicalFolder, platform))
    .digest('hex')
  return `custom-${digest.slice(0, 16)}`
}

export function firefoxProfileSortRank(dirName: string): number {
  if (dirName.includes('default-release')) {
    return 0
  }
  if (dirName.includes('default')) {
    return 1
  }
  return 2
}

export function firefoxProfileDisplayName(dirName: string): string {
  return dirName.includes('.') ? dirName.split('.').slice(1).join('.') : dirName
}

export function errnoCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return typeof error.code === 'string' ? error.code : undefined
  }
  return undefined
}

export function firefoxInstallLocations(): FirefoxInstallLocation[] {
  if (process.platform === 'darwin') {
    const home = process.env.HOME ?? ''
    if (!home) {
      return []
    }
    const iniDir = join(home, 'Library', 'Application Support', 'Firefox')
    return [{ iniDir, profilesRoot: join(iniDir, 'Profiles'), isPrimary: true }]
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA ?? ''
    if (!appData) {
      return []
    }
    const iniDir = join(appData, 'Mozilla', 'Firefox')
    return [{ iniDir, profilesRoot: join(iniDir, 'Profiles'), isPrimary: true }]
  }
  const home = process.env.HOME ?? ''
  if (!home) {
    return []
  }
  const nativeDir = join(home, '.mozilla', 'firefox')
  // Firefox 147+ creates new profiles here when ~/.mozilla/firefox does not exist.
  const xdgConfigHome = process.env.XDG_CONFIG_HOME
  const xdgDir = join(
    xdgConfigHome && posix.isAbsolute(xdgConfigHome) ? xdgConfigHome : join(home, '.config'),
    'mozilla',
    'firefox'
  )
  const snapDir = join(home, 'snap', 'firefox', 'common', '.mozilla', 'firefox')
  const flatpakAppDir = join(home, '.var', 'app', 'org.mozilla.firefox')
  const flatpakDir = join(flatpakAppDir, '.mozilla', 'firefox')
  // Flatpak sets XDG_CONFIG_HOME to the app's config folder, so Firefox 147+ lands here.
  const flatpakXdgDir = join(flatpakAppDir, 'config', 'mozilla', 'firefox')
  return [
    { iniDir: nativeDir, profilesRoot: nativeDir, isPrimary: true },
    { iniDir: xdgDir, profilesRoot: xdgDir, isPrimary: false },
    { iniDir: snapDir, profilesRoot: snapDir, isPrimary: false },
    { iniDir: flatpakDir, profilesRoot: flatpakDir, isPrimary: false },
    { iniDir: flatpakXdgDir, profilesRoot: flatpakXdgDir, isPrimary: false }
  ]
}
