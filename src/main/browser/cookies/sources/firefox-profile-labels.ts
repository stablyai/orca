import { join } from 'node:path'
import type { DiscoveredFirefoxProfile, FirefoxDiscoveryFs } from './firefox-profile-discovery'
import {
  MAX_PROFILES_INI_BYTES,
  firefoxProfileFolderKey,
  parseFirefoxProfilesIni,
  type FirefoxIniProfile
} from './firefox-profiles-ini'

export function firefoxPathSpelling(folder: string): string {
  return process.platform === 'win32'
    ? folder.replace(/^[a-z]:/, (drive) => drive.toUpperCase())
    : folder
}

async function readProfilesIniFromDir(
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

export type FirefoxRegistrations = Awaited<ReturnType<typeof readFirefoxRegistrations>>

// Collect labels and deduplicate registrations before probing external folders.
export async function readFirefoxRegistrations(
  fsApi: FirefoxDiscoveryFs,
  iniDirsToRead: readonly string[],
  scannedPaths: ReadonlyMap<string, string>
) {
  const names = new Map<string, string>()
  const pending = new Map<string, string>()
  const registrations = new Map<string, string>()
  for (const iniDir of iniDirsToRead) {
    const registered = await readProfilesIniFromDir(iniDir, fsApi)
    registered.sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
    for (const profile of registered) {
      const spelling = firefoxPathSpelling(profile.folder)
      if (profile.name && !names.has(spelling)) {
        names.set(spelling, profile.name)
      }
      const lexicalKey = firefoxProfileFolderKey(profile.folder)
      if (scannedPaths.get(lexicalKey) !== spelling) {
        pending.set(profile.folder, lexicalKey)
        registrations.set(lexicalKey, registrations.get(lexicalKey) ?? profile.folder)
      }
    }
  }

  return { names, pending, registrations }
}

// Bind the name only after discovery so an alias cannot change a saved profile ID.
export function applyFirefoxProfileNames(
  folders: DiscoveredFirefoxProfile[],
  scannedCount: number,
  names: ReadonlyMap<string, string>,
  resolved: ReadonlyMap<string, string>,
  inodeByFolder: ReadonlyMap<string, string | null>
): void {
  if (names.size === 0) {
    return
  }
  const canonical = new Map<string, string>()
  for (const [folder, real] of resolved) {
    const inode = inodeByFolder.get(folder)
    if (inode && !canonical.has(inode)) {
      canonical.set(inode, real)
    }
  }
  // If realpath failed, bind aliases with a verified inode to the retained folder.
  for (const profile of folders) {
    const folder = firefoxPathSpelling(profile.folder)
    const inode = inodeByFolder.get(folder)
    if (inode && !canonical.has(inode)) {
      canonical.set(inode, folder)
    }
  }
  function target(folder: string): string {
    const inode = inodeByFolder.get(folder)
    return (inode && canonical.get(inode)) ?? resolved.get(folder) ?? folder
  }
  const aliases = new Map<string, string>()
  for (const [folder, name] of names) {
    const path = target(folder)
    if (!aliases.has(path)) {
      aliases.set(path, name)
    }
  }
  for (const [index, profile] of folders.entries()) {
    const folder = firefoxPathSpelling(profile.folder)
    const path = target(folder)
    const direct = index < scannedCount ? names.get(folder) : undefined
    profile.name = direct ?? names.get(path) ?? aliases.get(path) ?? profile.name
  }
}
