import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { applyFirefoxProfileNames, firefoxPathSpelling } from './firefox-profile-labels'
import { basename, join, resolve } from 'node:path'
import {
  MAX_PROFILES_INI_BYTES,
  errnoCode,
  firefoxCustomProfileId,
  firefoxInstallLocations,
  firefoxProfileDisplayName,
  firefoxProfileFolderKey,
  firefoxProfileSortRank,
  isFirefoxCustomProfileId,
  parseFirefoxProfilesIni,
  type FirefoxIniProfile
} from './firefox-profiles-ini'

const PROBE_CONCURRENCY = 8

export type FirefoxFolderStat = {
  isDirectory: () => boolean
  isFile: () => boolean
  size: bigint
  dev: bigint
  ino: bigint
}

export type FirefoxDiscoveryFs = {
  readDirEntries: (dir: string) => Promise<{ name: string; isDirectory: () => boolean }[]>
  readUtf8: (filePath: string) => Promise<string>
  statPath: (targetPath: string) => Promise<FirefoxFolderStat | null>
  realpath: (targetPath: string) => Promise<string | null>
  isSafeDirName: (name: string) => boolean
}

export type DiscoveredFirefoxProfile = {
  name: string
  directory: string
  folder: string
}

type ProbedIniEntry = {
  profile: FirefoxIniProfile
  lexicalKey: string
  stat: FirefoxFolderStat | null
  realFolder: string | null
}

function inodeKey(stat: FirefoxFolderStat | null): string | null {
  // Some virtual/network Windows filesystems report ino === 0n.
  return stat && stat.ino !== 0n ? `${stat.dev}:${stat.ino}` : null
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

export async function discoverFirefoxProfilesWithFs(
  fsApi: FirefoxDiscoveryFs
): Promise<DiscoveredFirefoxProfile[]> {
  const locations = firefoxInstallLocations()
  if (locations.length === 0) {
    return []
  }
  const isWin32 = process.platform === 'win32'
  const folders: DiscoveredFirefoxProfile[] = []
  const usedIds = new Set<string>()
  const seenLexical = new Set<string>()
  const seenRealPaths = new Map<string, string>()
  const seenInodes = new Set<string>()
  const seenRootInodes = new Set<string>()
  const scannedRootBatches: { profilesRoot: string; dirs: string[] }[] = []
  const iniDirsToRead: string[] = []
  let firstScannedRoot: string | null = null

  // Pass 1: scan all installation roots before reading any profiles.ini so cross-location aliases always deduplicate.
  for (const location of locations) {
    let rootMissing = false
    let entries: string[] = []
    try {
      const dirEntries = await fsApi.readDirEntries(location.profilesRoot)
      entries = dirEntries
        .filter((e) => e.isDirectory() && fsApi.isSafeDirName(e.name))
        .map((e) => e.name)
    } catch (error) {
      const code = errnoCode(error)
      rootMissing = code === 'ENOENT' || code === 'ENOTDIR'
    }

    let duplicateLocation = false
    if (entries.length > 0) {
      if (firstScannedRoot !== null) {
        if (seenRootInodes.size === 0) {
          const firstInode = inodeKey(await fsApi.statPath(firstScannedRoot))
          if (firstInode) {
            seenRootInodes.add(firstInode)
          }
        }
        const locInode = inodeKey(await fsApi.statPath(location.profilesRoot))
        if (locInode && seenRootInodes.has(locInode)) {
          duplicateLocation = true
        } else if (locInode) {
          seenRootInodes.add(locInode)
        }
      } else {
        firstScannedRoot = location.profilesRoot
      }

      if (!duplicateLocation) {
        // Firefox usually uses default-release as the primary profile.
        entries.sort((a, b) => firefoxProfileSortRank(a) - firefoxProfileSortRank(b))
        const resolvedRoot = resolve(location.profilesRoot)
        const realRootForSecondary = location.isPrimary
          ? null
          : ((await fsApi.realpath(resolvedRoot)) ?? resolvedRoot)
        scannedRootBatches.push({ profilesRoot: resolvedRoot, dirs: entries })

        for (const dir of entries) {
          const folder = join(resolvedRoot, dir)
          const lexicalKey = isWin32 ? folder.toLowerCase() : folder
          if (seenLexical.has(lexicalKey)) {
            continue
          }
          // Primary dirs matching custom-<hex> are hashed so they can never hijack a custom profile id.
          const id =
            location.isPrimary && !isFirefoxCustomProfileId(dir)
              ? dir
              : firefoxCustomProfileId(
                  realRootForSecondary
                    ? join(realRootForSecondary, dir)
                    : ((await fsApi.realpath(folder)) ?? folder)
                )
          if (usedIds.has(id)) {
            continue
          }
          seenLexical.add(lexicalKey)
          usedIds.add(id)
          folders.push({ name: firefoxProfileDisplayName(dir), directory: id, folder })
        }
      }
    }

    if (!duplicateLocation && !(rootMissing && location.iniDir === location.profilesRoot)) {
      iniDirsToRead.push(location.iniDir)
    }
  }

  // Pass 2: collect all profiles.ini entries across locations and deduplicate lexical hits before any FS probes.
  const names = new Map<string, string>()
  const pending: { profile: FirefoxIniProfile; lexicalKey: string }[] = []
  for (const iniDir of iniDirsToRead) {
    const registered = await readProfilesIniFromDir(iniDir, fsApi)
    if (registered.length === 0) {
      continue
    }
    registered.sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
    for (const profile of registered) {
      const spelling = firefoxPathSpelling(profile.folder)
      if (profile.name && !names.has(spelling)) {
        names.set(spelling, profile.name)
      }
      const lexicalKey = firefoxProfileFolderKey(profile.folder)
      if (seenLexical.has(lexicalKey)) {
        continue
      }
      // Mark attempted immediately so repeated missing or duplicate entries in profiles.ini are probed once.
      seenLexical.add(lexicalKey)
      pending.push({ profile, lexicalKey })
    }
  }

  const resolved = new Map<string, string>()
  const inodeByFolder = new Map<string, string | null>()
  async function labelProfiles(): Promise<DiscoveredFirefoxProfile[]> {
    if (isWin32 && names.size > 0) {
      // Only trust a case variant when both spellings belong to the same directory.
      const scanned = new Map(
        folders.map(({ folder }) => [firefoxProfileFolderKey(folder), firefoxPathSpelling(folder)])
      )
      const aliases = [...names].flatMap(([path, name]) => {
        const folder = scanned.get(firefoxProfileFolderKey(path))
        return folder && path !== folder && !names.has(folder) ? [{ path, name, folder }] : []
      })
      const matches = await mapWithConcurrency(
        aliases,
        PROBE_CONCURRENCY,
        async ({ path, name, folder }) => {
          const inode = inodeKey(await fsApi.statPath(path))
          return inode && inode === inodeKey(await fsApi.statPath(folder)) ? { folder, name } : null
        }
      )
      for (const match of matches) {
        if (match && !names.has(match.folder)) {
          names.set(match.folder, match.name)
        }
      }
    }
    applyFirefoxProfileNames(folders, names, resolved, inodeByFolder)
    return folders
  }

  if (pending.length === 0) {
    return labelProfiles()
  }

  // Lazily index scanned root realpaths (once per root, never per child dir) and lowercase basenames for alias checks.
  const rootFoldersByBasenameLower = new Map<string, string[]>()
  for (const batch of scannedRootBatches) {
    const realRoot = await fsApi.realpath(batch.profilesRoot)
    const rootForChildren = realRoot && realRoot !== batch.profilesRoot ? realRoot : null
    for (const dir of batch.dirs) {
      const folder = join(batch.profilesRoot, dir)
      if (rootForChildren) {
        const realChild = join(rootForChildren, dir)
        resolved.set(firefoxPathSpelling(folder), realChild)
        seenRealPaths.set(isWin32 ? realChild.toLowerCase() : realChild, folder)
      }
      const baseLower = dir.toLowerCase()
      const existing = rootFoldersByBasenameLower.get(baseLower)
      if (existing) {
        existing.push(folder)
      } else {
        rootFoldersByBasenameLower.set(baseLower, [folder])
      }
    }
  }

  // Probe external entries concurrently with bounded parallelism off the main event loop, then merge in order.
  const probed = await mapWithConcurrency<
    { profile: FirefoxIniProfile; lexicalKey: string },
    ProbedIniEntry
  >(pending, PROBE_CONCURRENCY, async ({ profile, lexicalKey }) => {
    const stat = await fsApi.statPath(profile.folder)
    if (!stat || !stat.isDirectory()) {
      return { profile, lexicalKey, stat: null, realFolder: profile.folder }
    }
    const realFolder = await fsApi.realpath(profile.folder)
    return { profile, lexicalKey, stat, realFolder }
  })

  async function indexScannedFolder(folder: string): Promise<string | null> {
    const spelling = firefoxPathSpelling(folder)
    if (!inodeByFolder.has(spelling)) {
      const inode = inodeKey(await fsApi.statPath(folder))
      inodeByFolder.set(spelling, inode)
    }
    return inodeByFolder.get(spelling) ?? null
  }

  for (const entry of probed) {
    if (!entry.stat) {
      continue
    }
    const realFolder = entry.realFolder ?? entry.profile.folder
    const spelling = firefoxPathSpelling(entry.profile.folder)
    if (entry.realFolder) {
      resolved.set(spelling, entry.realFolder)
    }
    const entryInode = inodeKey(entry.stat)
    inodeByFolder.set(spelling, entryInode)
    const realKey = firefoxProfileFolderKey(realFolder)
    const previous = seenRealPaths.get(realKey)
    if (previous) {
      // A Windows junction can have a case-sensitive target. Verify its label without adding an ID.
      if (isWin32 && entryInode && realFolder !== resolved.get(firefoxPathSpelling(previous))) {
        await indexScannedFolder(previous)
      }
      continue
    }
    if (realKey !== entry.lexicalKey && seenLexical.has(realKey)) {
      continue
    }
    if (entryInode && seenInodes.has(entryInode)) {
      continue
    }

    // Check case-insensitive root alias matching the resolved target basename (works for any root size and symlink name).
    if (entryInode) {
      const base = basename(realFolder).toLowerCase()
      const candidates = rootFoldersByBasenameLower.get(base)
      if (candidates) {
        rootFoldersByBasenameLower.delete(base)
        for (const candidate of candidates) {
          const inode = await indexScannedFolder(candidate)
          if (inode) {
            seenInodes.add(inode)
          }
        }
        if (seenInodes.has(entryInode)) {
          continue
        }
      }
    }

    const id = firefoxCustomProfileId(realFolder)
    if (usedIds.has(id)) {
      continue
    }
    seenRealPaths.set(realKey, entry.profile.folder)
    if (entryInode) {
      seenInodes.add(entryInode)
    }
    usedIds.add(id)
    folders.push({
      name: basename(entry.profile.folder),
      directory: id,
      folder: entry.profile.folder
    })
  }

  return labelProfiles()
}
