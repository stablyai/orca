import { readFileSync } from 'node:fs'
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  discoverFirefoxProfilesWithFs,
  type DiscoveredFirefoxProfile
} from './firefox-profile-discovery'
import { firefoxInstallLocations } from './firefox-profiles-ini'
import type { BrowserSessionProfileSource } from '../../../../shared/browser/workspaces/browser-workspace-types'

export type BrowserProfile = {
  name: string
  directory: string
  /** Optional signed-in account (e.g. Chrome email) for distinguishing profiles like "Person 1". */
  account?: string
}

export type DetectedBrowser = {
  family: BrowserSessionProfileSource['browserFamily']
  label: string
  cookiesPath: string
  keychainService?: string
  keychainAccount?: string
  profiles: BrowserProfile[]
  selectedProfile: string
  // Firefox only: maps each discovered profile id to its folder (main-process only).
  profileFolders?: ReadonlyMap<string, string>
  // Chromium only: the install root chosen at detection, reused by every category of one import.
  rootPath?: string
}

export type ChromiumBrowserDef = {
  family: BrowserSessionProfileSource['browserFamily']
  label: string
  keychainService: string
  keychainAccount: string
  // Linux libsecret `application` attributes to probe; defaults to keychainAccount lowercased without spaces.
  linuxKeyringApplication?: string
  linuxKeyringApplications?: readonly string[]
  // Linux KWallet service and folder names.
  linuxKwalletEntry?: { service: string; folder: string }
  // XDG portal app ids for v12 keys: the Flatpak id, the id an unpatched Chromium registers, and '' (unregistered).
  linuxPortalAppIds?: readonly string[]
  linuxFlatpakId?: string
  // Snap profile roots relative to $HOME.
  linuxSnapRoots?: readonly string[]
  macRoot?: string
  winRoot?: string
  linuxRoot?: string
}

export const CHROMIUM_BROWSERS: ChromiumBrowserDef[] = [
  {
    family: 'chrome',
    label: 'Google Chrome',
    keychainService: 'Chrome Safe Storage',
    keychainAccount: 'Chrome',
    linuxKwalletEntry: { service: 'Chrome Safe Storage', folder: 'Chrome Keys' },
    linuxPortalAppIds: ['com.google.Chrome', ''],
    linuxFlatpakId: 'com.google.Chrome',
    macRoot: 'Google/Chrome',
    winRoot: 'Google/Chrome/User Data',
    linuxRoot: 'google-chrome'
  },
  {
    family: 'edge',
    label: 'Microsoft Edge',
    keychainService: 'Microsoft Edge Safe Storage',
    keychainAccount: 'Microsoft Edge',
    linuxKeyringApplications: ['chromium', 'microsoft-edge'],
    linuxKwalletEntry: { service: 'Chromium Safe Storage', folder: 'Chromium Keys' },
    linuxPortalAppIds: ['com.microsoft.Edge', 'org.chromium.Chromium', ''],
    linuxFlatpakId: 'com.microsoft.Edge',
    macRoot: 'Microsoft Edge',
    winRoot: 'Microsoft/Edge/User Data',
    linuxRoot: 'microsoft-edge'
  },
  {
    family: 'arc',
    label: 'Arc',
    keychainService: 'Arc Safe Storage',
    keychainAccount: 'Arc',
    macRoot: 'Arc/User Data'
  },
  {
    family: 'brave',
    label: 'Brave',
    keychainService: 'Brave Safe Storage',
    keychainAccount: 'Brave',
    linuxKeyringApplication: 'brave',
    linuxKwalletEntry: { service: 'Brave Safe Storage', folder: 'Brave Keys' },
    linuxPortalAppIds: ['com.brave.Browser', 'org.chromium.Chromium', ''],
    linuxFlatpakId: 'com.brave.Browser',
    linuxSnapRoots: ['snap/brave/current/.config/BraveSoftware/Brave-Browser'],
    macRoot: 'BraveSoftware/Brave-Browser',
    winRoot: 'BraveSoftware/Brave-Browser/User Data',
    linuxRoot: 'BraveSoftware/Brave-Browser'
  },
  {
    family: 'chromium',
    label: 'Chromium',
    keychainService: 'Chromium Safe Storage',
    keychainAccount: 'Chromium',
    linuxKeyringApplication: 'chromium',
    linuxKwalletEntry: { service: 'Chromium Safe Storage', folder: 'Chromium Keys' },
    linuxPortalAppIds: ['org.chromium.Chromium', ''],
    linuxFlatpakId: 'org.chromium.Chromium',
    linuxSnapRoots: ['snap/chromium/common/chromium'],
    macRoot: 'Chromium',
    winRoot: 'Chromium/User Data',
    linuxRoot: 'chromium'
  },
  {
    family: 'comet',
    label: 'Comet',
    keychainService: 'Comet Safe Storage',
    keychainAccount: 'Comet',
    macRoot: 'Comet',
    winRoot: 'Perplexity/Comet/User Data'
  },
  {
    family: 'helium',
    label: 'Helium',
    keychainService: 'Helium Storage Key',
    keychainAccount: 'Helium',
    macRoot: 'net.imput.helium'
    // Only the macOS install is verified.
  },
  {
    family: 'vivaldi',
    label: 'Vivaldi',
    keychainService: 'Vivaldi Safe Storage',
    keychainAccount: 'Vivaldi',
    macRoot: 'Vivaldi',
    winRoot: 'Vivaldi/User Data',
    linuxRoot: 'vivaldi',
    // Vivaldi on Linux keeps Chrome's keyring and KWallet entry names (matches yt-dlp and browser_cookie3).
    linuxKeyringApplication: 'chrome',
    linuxKwalletEntry: { service: 'Chrome Safe Storage', folder: 'Chrome Keys' },
    linuxPortalAppIds: ['com.vivaldi.Vivaldi', 'org.chromium.Chromium', ''],
    linuxFlatpakId: 'com.vivaldi.Vivaldi',
    linuxSnapRoots: ['snap/vivaldi/current/.config/vivaldi']
  }
]

export async function browserRootPath(def: ChromiumBrowserDef): Promise<string | null> {
  if (process.platform === 'darwin') {
    if (!def.macRoot) {
      return null
    }
    const home = process.env.HOME ?? ''
    return join(home, 'Library', 'Application Support', def.macRoot)
  }
  if (process.platform === 'win32') {
    if (!def.winRoot) {
      return null
    }
    const localAppData = process.env.LOCALAPPDATA ?? ''
    if (!localAppData) {
      return null
    }
    return join(localAppData, def.winRoot)
  }
  if (!def.linuxRoot) {
    return null
  }
  const home = process.env.HOME ?? ''
  const nativeRoot = join(process.env.XDG_CONFIG_HOME ?? join(home, '.config'), def.linuxRoot)
  const sandboxedRoots = [
    ...(def.linuxFlatpakId
      ? [join(home, '.var', 'app', def.linuxFlatpakId, 'config', def.linuxRoot)]
      : []),
    ...(def.linuxSnapRoots ?? []).map((root) => join(home, root))
  ]
  // Flatpak and Snap installs keep their profiles inside the sandbox; the most recently used install
  // wins. Callers resolve this once per import and reuse it (DetectedBrowser.rootPath).
  let newest: { root: string; mtimeMs: number } | null = null
  for (const root of [nativeRoot, ...sandboxedRoots]) {
    const mtimeMs = await stat(join(root, 'Local State')).then(
      (info) => (info.isFile() ? info.mtimeMs : null),
      () => null
    )
    if (mtimeMs !== null && (!newest || mtimeMs > newest.mtimeMs)) {
      newest = { root, mtimeMs }
    }
  }
  return newest?.root ?? nativeRoot
}

export function isSafeBrowserProfileDirectory(directory: string): boolean {
  return (
    directory.length > 0 &&
    directory !== '.' &&
    !directory.includes('\0') &&
    !directory.includes('/') &&
    !directory.includes('\\') &&
    !directory.includes('..')
  )
}

export type DiscoveredChromiumProfiles = {
  profiles: BrowserProfile[]
  preferredDirectories: string[]
}

function readPreferredProfileDirectories(profileSection: Record<string, unknown>): string[] {
  const preferred: string[] = []
  const seen = new Set<string>()
  const add = (value: unknown): void => {
    if (typeof value !== 'string' || !isSafeBrowserProfileDirectory(value) || seen.has(value)) {
      return
    }
    seen.add(value)
    preferred.push(value)
  }
  add(profileSection.last_used)
  if (Array.isArray(profileSection.last_active_profiles)) {
    for (const dir of profileSection.last_active_profiles) {
      add(dir)
    }
  }
  return preferred
}

// Local State maps profile directories to display names and recency hints.
export function discoverChromiumProfiles(browserRoot: string): DiscoveredChromiumProfiles {
  try {
    const localStatePath = join(browserRoot, 'Local State')
    const raw = readFileSync(localStatePath, 'utf-8')
    const localState: unknown = JSON.parse(raw)
    const profileSection =
      isRecord(localState) && isRecord(localState.profile) ? localState.profile : null
    if (!profileSection || !isRecord(profileSection.info_cache)) {
      return { profiles: [{ name: 'Default', directory: 'Default' }], preferredDirectories: [] }
    }
    const profiles: BrowserProfile[] = []
    for (const [dir, info] of Object.entries(profileSection.info_cache)) {
      // External profile metadata becomes a filesystem path segment.
      if (!isSafeBrowserProfileDirectory(dir)) {
        continue
      }
      const meta = isRecord(info) ? info : null
      const profileName =
        typeof meta?.name === 'string' && meta.name.trim() ? meta.name.trim() : dir
      const account =
        typeof meta?.user_name === 'string' && meta.user_name.trim()
          ? meta.user_name.trim()
          : undefined
      profiles.push(
        account
          ? { name: profileName, directory: dir, account }
          : { name: profileName, directory: dir }
      )
    }
    if (profiles.length === 0) {
      return { profiles: [{ name: 'Default', directory: 'Default' }], preferredDirectories: [] }
    }
    return {
      profiles,
      preferredDirectories: readPreferredProfileDirectories(profileSection)
    }
  } catch {
    return { profiles: [{ name: 'Default', directory: 'Default' }], preferredDirectories: [] }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export type FirefoxProfileFolder = DiscoveredFirefoxProfile

export function firefoxProfilesRoot(): string | null {
  return firefoxInstallLocations()[0]?.profilesRoot ?? null
}

export async function discoverFirefoxProfiles(): Promise<FirefoxProfileFolder[]> {
  return discoverFirefoxProfilesWithFs({
    readDirEntries: (dir) => readdir(dir, { withFileTypes: true }),
    readUtf8: (filePath) => readFile(filePath, 'utf8'),
    statPath: async (targetPath) => {
      try {
        return await stat(targetPath, { bigint: true })
      } catch {
        return null
      }
    },
    realpath: async (targetPath) => {
      try {
        return await realpath(targetPath)
      } catch {
        return null
      }
    },
    isSafeDirName: isSafeBrowserProfileDirectory
  })
}

const COOKIE_PROBE_BATCH_SIZE = 8

async function hasCookieFile(cookiesPath: string): Promise<boolean> {
  try {
    return (await stat(cookiesPath)).isFile()
  } catch {
    return false
  }
}

export async function detectFirefox(): Promise<DetectedBrowser | null> {
  const folders = await discoverFirefoxProfiles()
  if (folders.length === 0) {
    return null
  }
  const makeDetected = (profile: FirefoxProfileFolder, cookiesPath: string): DetectedBrowser => ({
    family: 'firefox',
    label: 'Firefox',
    cookiesPath,
    profiles: folders.map(({ name, directory }) => ({ name, directory })),
    selectedProfile: profile.directory,
    profileFolders: new Map(folders.map(({ directory, folder }) => [directory, folder]))
  })

  // Probe the highest-priority profile alone first so the common single-hit case runs one stat.
  const firstCookiesPath = join(folders[0].folder, 'cookies.sqlite')
  if (await hasCookieFile(firstCookiesPath)) {
    return makeDetected(folders[0], firstCookiesPath)
  }

  // Probe remaining profiles in order-preserving concurrent batches so missing external cookie stores don't accumulate serial latency.
  for (let offset = 1; offset < folders.length; offset += COOKIE_PROBE_BATCH_SIZE) {
    const batch = folders.slice(offset, offset + COOKIE_PROBE_BATCH_SIZE)
    const checks = await Promise.all(
      batch.map(async (profile) => {
        const cookiesPath = join(profile.folder, 'cookies.sqlite')
        return (await hasCookieFile(cookiesPath)) ? { profile, cookiesPath } : null
      })
    )
    const hit = checks.find((entry) => entry !== null)
    if (hit) {
      return makeDetected(hit.profile, hit.cookiesPath)
    }
  }
  return null
}
