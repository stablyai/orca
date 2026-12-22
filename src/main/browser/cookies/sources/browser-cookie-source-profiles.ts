import { readFileSync } from 'node:fs'
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  discoverFirefoxProfilesWithFs,
  type DiscoveredFirefoxProfile
} from './firefox-profile-discovery'
import {
  firefoxDisplayLabel,
  firefoxInstallLocations,
  firefoxLabelKey
} from './firefox-profiles-ini'
import { resolveLinuxBrowserRoot } from './linux-browser-root'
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
    // Vivaldi on Linux keeps Chrome's keyring and KWallet entry names.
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
  return resolveLinuxBrowserRoot({
    linuxRoot: def.linuxRoot,
    linuxFlatpakId: def.linuxFlatpakId,
    linuxSnapRoots: def.linuxSnapRoots
  })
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

export function firefoxImportProfiles(rows: { profile: BrowserProfile }[]): BrowserProfile[] {
  const counts = new Map<string, number>()
  const labels = rows.map(({ profile }) => firefoxDisplayLabel(profile.name))
  const keys = labels.map(firefoxLabelKey)
  for (const key of keys) {
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const qualifiedName = (directory: string, i: number) => {
    const folder = firefoxLabelKey(directory) ? firefoxDisplayLabel(directory) : String(i + 1)
    return keys[i] ? `${folder} · ${labels[i]}` : folder
  }
  const profiles = rows.map(({ profile: { directory } }, i) => ({
    name: keys[i] && counts.get(keys[i]) === 1 ? labels[i] : qualifiedName(directory, i),
    directory
  }))
  // A registered name can itself equal a generated label.
  if (new Set(profiles.map(({ name }) => firefoxLabelKey(name))).size !== profiles.length) {
    profiles.forEach((profile, i) => {
      profile.name = `${i + 1}. ${qualifiedName(profile.directory, i)}`
    })
  }
  return profiles
}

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
