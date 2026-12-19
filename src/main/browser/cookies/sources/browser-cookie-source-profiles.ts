import { readFileSync } from 'node:fs'
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  discoverFirefoxProfilesWithFs,
  type DiscoveredFirefoxProfile
} from './firefox-profile-discovery'
import { firefoxInstallLocations } from './firefox-profiles-ini'
import { resolveLinuxBrowserRoot } from './linux-browser-root'
import type { ChromiumBrowserDef } from './chromium-browser-defs'
import type { BrowserSessionProfileSource } from '../../../../shared/browser/workspaces/browser-workspace-types'

export { CHROMIUM_BROWSERS, type ChromiumBrowserDef } from './chromium-browser-defs'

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
