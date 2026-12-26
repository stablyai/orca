import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { applyFirefoxProfileNames, firefoxPathSpelling } from './firefox-profile-labels'
import { basename, join, resolve } from 'node:path'
import {
  MAX_PROFILES_INI_BYTES,
  errnoCode,
  firefoxCustomProfileId,
  firefoxCustomProfileIdFromKey,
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
  const scannedPaths = new Map<string, string>()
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
        const retained: string[] = []
        scannedRootBatches.push({ profilesRoot: resolvedRoot, dirs: retained })

        for (const dir of entries) {
          const folder = join(resolvedRoot, dir)
          const lexicalKey = isWin32 ? folder.toLowerCase() : folder
          if (scannedPaths.has(lexicalKey)) {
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
          retained.push(dir)
          scannedPaths.set(lexicalKey, firefoxPathSpelling(folder))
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
  const pending = new Map<string, string>()
  const registrations = new Map<string, string>()
  const scannedCount = folders.length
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

  const resolved = new Map<string, string>()
  const inodeByFolder = new Map<string, string | null>()
  async function indexFolder(folder: string): Promise<string | null> {
    const spelling = firefoxPathSpelling(folder)
    if (!inodeByFolder.has(spelling)) {
      inodeByFolder.set(spelling, inodeKey(await fsApi.statPath(folder)))
    }
    return inodeByFolder.get(spelling) ?? null
  }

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
          const inode = await indexFolder(path)
          return inode && inode === (await indexFolder(folder)) ? { folder, name } : null
        }
      )
      for (const match of matches) {
        if (match && !names.has(match.folder)) {
          names.set(match.folder, match.name)
        }
      }
    }
    applyFirefoxProfileNames(folders, scannedCount, names, resolved, inodeByFolder)
    return folders
  }

  if (pending.size === 0) {
    return labelProfiles()
  }

  // Lazily index scanned root realpaths (once per root, never per child dir) and lowercase basenames for alias checks.
  const realChildren = new Map<string, string>()
  const rootFoldersByBasenameLower = new Map<string, string[]>()
  for (const batch of scannedRootBatches) {
    const realRoot = await fsApi.realpath(batch.profilesRoot)
    const rootForChildren = realRoot && realRoot !== batch.profilesRoot ? realRoot : null
    for (const dir of batch.dirs) {
      const folder = join(batch.profilesRoot, dir)
      if (rootForChildren) {
        const realChild = join(rootForChildren, dir)
        resolved.set(firefoxPathSpelling(folder), firefoxPathSpelling(realChild))
        realChildren.set(firefoxProfileFolderKey(realChild), firefoxPathSpelling(folder))
      }
      const baseLower = dir.toLowerCase()
      const group = rootFoldersByBasenameLower.get(baseLower) ?? []
      group.push(folder)
      rootFoldersByBasenameLower.set(baseLower, group)
    }
  }

  const present = new Set<string>()
  const probed = await mapWithConcurrency(
    [...pending],
    PROBE_CONCURRENCY,
    async ([folder, key]) => {
      const first = registrations.get(key) === folder
      const scanned = scannedPaths.has(key) || realChildren.has(key)
      if (!first && !scanned) {
        return null
      }
      const stat = await fsApi.statPath(folder)
      if (!stat?.isDirectory()) {
        return null
      }
      present.add(scanned ? firefoxPathSpelling(folder) : key)
      const real = await fsApi.realpath(folder)
      return { key, folder, real, first, inode: inodeKey(stat) }
    }
  )

  // Retain existing IDs and ordering before admitting previously hidden aliases.
  const external: { folder: string; realFolder: string; inode: string | null; key: string }[] = []
  const recovered: typeof external = []
  for (const entry of probed) {
    if (!entry) {
      continue
    }
    const realFolder = entry.real ?? entry.folder
    const path = firefoxPathSpelling(realFolder)
    const spelling = firefoxPathSpelling(entry.folder)
    const entryInode = entry.inode
    if (entry.real) {
      resolved.set(spelling, path)
    }
    inodeByFolder.set(spelling, entryInode)
    const realKey = firefoxProfileFolderKey(realFolder)
    const scanned = scannedPaths.get(realKey) ?? realChildren.get(realKey)
    if (realKey !== entry.key && present.has(scanned ? path : realKey)) {
      continue
    }
    const previous = scanned ?? scannedPaths.get(entry.key)
    if (previous) {
      // Case-sensitive Windows folders can share a folded path. Require proof they differ.
      if (!isWin32 || !entryInode || previous === path || resolved.get(previous) === path) {
        continue
      }
      const priorInode = await indexFolder(previous)
      if (!priorInode || priorInode === entryInode) {
        continue
      }
    }
    // A verified case-sensitive sibling needs its own ID even if more siblings appear later.
    const key = previous ? `case\0${path}` : realKey
    const candidate = { folder: entry.folder, realFolder, inode: entryInode, key }
    if (!previous && entry.first && (realKey === entry.key || !registrations.has(realKey))) {
      external.push(candidate)
    } else {
      recovered.push(candidate)
    }
  }

  recovered.sort((a, b) => (a.realFolder < b.realFolder ? -1 : a.realFolder > b.realFolder ? 1 : 0))
  for (const { folder, realFolder, inode: entryInode, key } of external.concat(recovered)) {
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
          const inode = await indexFolder(candidate)
          if (inode) {
            seenInodes.add(inode)
          }
        }
        if (seenInodes.has(entryInode)) {
          continue
        }
      }
    }

    const id = firefoxCustomProfileIdFromKey(key)
    if (usedIds.has(id)) {
      continue
    }
    if (entryInode) {
      seenInodes.add(entryInode)
    }
    usedIds.add(id)
    folders.push({ name: basename(folder), directory: id, folder })
  }

  return labelProfiles()
}
