import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  firefoxCustomProfileId,
  firefoxProfileFolderKey,
  parseFirefoxProfilesIni
} from './firefox-profile-registry'
import type { BrowserSessionProfileSource } from '../../../../shared/browser/workspaces/browser-workspace-types'

export type BrowserProfile = {
  name: string
  directory: string
}

export type DetectedBrowser = {
  family: BrowserSessionProfileSource['browserFamily']
  label: string
  cookiesPath: string
  keychainService?: string
  keychainAccount?: string
  profiles: BrowserProfile[]
  selectedProfile: string
  /** Firefox only: each listed profile's folder by id. Main-only; pickers get `profiles`. */
  profileFolders?: ReadonlyMap<string, string>
}

export type ChromiumBrowserDef = {
  family: BrowserSessionProfileSource['browserFamily']
  label: string
  keychainService: string
  keychainAccount: string
  // Linux libsecret `application` attribute; defaults to keychainAccount lowercased without spaces.
  linuxKeyringApplication?: string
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
    macRoot: 'Google/Chrome',
    winRoot: 'Google/Chrome/User Data',
    linuxRoot: 'google-chrome'
  },
  {
    family: 'edge',
    label: 'Microsoft Edge',
    keychainService: 'Microsoft Edge Safe Storage',
    keychainAccount: 'Microsoft Edge',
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
    family: 'chromium',
    label: 'Brave',
    keychainService: 'Brave Safe Storage',
    keychainAccount: 'Brave',
    macRoot: 'BraveSoftware/Brave-Browser',
    winRoot: 'BraveSoftware/Brave-Browser/User Data',
    linuxRoot: 'BraveSoftware/Brave-Browser'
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
    // Vivaldi on Linux keeps Chrome's libsecret entry name (matches yt-dlp and browser_cookie3).
    linuxKeyringApplication: 'chrome'
  }
]

export function browserRootPath(def: ChromiumBrowserDef): string | null {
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
  const configHome = process.env.XDG_CONFIG_HOME ?? join(process.env.HOME ?? '', '.config')
  return join(configHome, def.linuxRoot)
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

// Local State maps profile directories to display names.
export function discoverProfiles(browserRoot: string): BrowserProfile[] {
  try {
    const localStatePath = join(browserRoot, 'Local State')
    if (!existsSync(localStatePath)) {
      return [{ name: 'Default', directory: 'Default' }]
    }
    const raw = readFileSync(localStatePath, 'utf-8')
    const localState = JSON.parse(raw)
    const infoCache = localState?.profile?.info_cache
    if (!infoCache || typeof infoCache !== 'object') {
      return [{ name: 'Default', directory: 'Default' }]
    }
    const profiles: BrowserProfile[] = []
    for (const [dir, info] of Object.entries(infoCache)) {
      // External profile metadata becomes a filesystem path segment.
      if (!isSafeBrowserProfileDirectory(dir)) {
        continue
      }
      const profileName = (info as { name?: string })?.name ?? dir
      profiles.push({ name: profileName, directory: dir })
    }
    return profiles.length > 0 ? profiles : [{ name: 'Default', directory: 'Default' }]
  } catch {
    return [{ name: 'Default', directory: 'Default' }]
  }
}

export function firefoxProfilesRoot(): string | null {
  if (process.platform === 'darwin') {
    const home = process.env.HOME ?? ''
    return join(home, 'Library', 'Application Support', 'Firefox', 'Profiles')
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA ?? ''
    return appData ? join(appData, 'Mozilla', 'Firefox', 'Profiles') : null
  }
  const home = process.env.HOME ?? ''
  return join(home, '.mozilla', 'firefox')
}

export type FirefoxProfileFolder = BrowserProfile & { folder: string }

/** Folders in the profiles root, then folders profiles.ini registers elsewhere. Selection must
 *  name an entry of this list, so the renderer never supplies a path. */
export function discoverFirefoxProfiles(): FirefoxProfileFolder[] {
  const profilesRoot = firefoxProfilesRoot()
  if (!profilesRoot) {
    return []
  }
  const folders: FirefoxProfileFolder[] = []
  try {
    // A missing root throws here, which the catch below treats as no listed folders.
    const entries = readdirSync(profilesRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
    // Firefox usually uses default-release as the primary profile.
    const sorted = entries.sort((a, b) => {
      if (a.includes('default-release')) {
        return -1
      }
      if (b.includes('default-release')) {
        return 1
      }
      if (a.includes('default')) {
        return -1
      }
      if (b.includes('default')) {
        return 1
      }
      return 0
    })
    for (const dir of sorted) {
      const label = dir.includes('.') ? dir.split('.').slice(1).join('.') : dir
      folders.push({ name: label, directory: dir, folder: join(profilesRoot, dir) })
    }
  } catch {
    // An unreadable profiles root still leaves the registered folders below.
  }
  const seen = new Set(folders.map((profile) => firefoxProfileFolderKey(profile.folder)))
  const ids = new Set(folders.map((profile) => profile.directory))
  // macOS and Windows keep profiles.ini one level above Profiles; Linux keeps it beside the profiles.
  const iniDir =
    process.platform === 'darwin' || process.platform === 'win32'
      ? dirname(profilesRoot)
      : profilesRoot
  let iniText = ''
  try {
    iniText = readFileSync(join(iniDir, 'profiles.ini'), 'utf8')
  } catch {
    // No profiles.ini: Firefox has only ever used the profiles root.
  }
  for (const registered of parseFirefoxProfilesIni(iniText, iniDir)) {
    const key = firefoxProfileFolderKey(registered.folder)
    const id = firefoxCustomProfileId(registered.folder)
    // Why skip on a taken id: one id must name one folder, or selection could open the other.
    if (!seen.has(key) && !ids.has(id)) {
      seen.add(key)
      ids.add(id)
      folders.push({ name: registered.name, directory: id, folder: registered.folder })
    }
  }
  return folders
}

export function detectFirefox(): DetectedBrowser | null {
  const folders = discoverFirefoxProfiles()
  const profiles = folders.map(({ name, directory }) => ({ name, directory }))
  const profileFolders = new Map(folders.map(({ directory, folder }) => [directory, folder]))
  for (const profile of folders) {
    const cookiesPath = join(profile.folder, 'cookies.sqlite')
    if (existsSync(cookiesPath)) {
      return {
        family: 'firefox',
        label: 'Firefox',
        cookiesPath,
        profiles,
        selectedProfile: profile.directory,
        profileFolders
      }
    }
  }
  return null
}
