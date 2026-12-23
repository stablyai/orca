import { basename, join, resolve } from 'node:path'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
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
  stat: FirefoxFolderStat | null
  realFolder: string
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
  fsApi: FirefoxDiscoveryFs,
  options?: { beforeAgentApproval?: boolean }
): Promise<DiscoveredFirefoxProfile[]> {
  const locations = firefoxInstallLocations()
  if (locations.length === 0) {
    return []
  }
  const isWin32 = process.platform === 'win32'
  const folders: DiscoveredFirefoxProfile[] = []
  const usedIds = new Set<string>()
  const byPath = new Map<string, DiscoveredFirefoxProfile>()
  const byInode = new Map<string, DiscoveredFirefoxProfile>()
  const named = new Set<DiscoveredFirefoxProfile>()
  const applyName = (profile: DiscoveredFirefoxProfile, name?: string) => {
    if (name && !named.has(profile)) {
      profile.name = name
      named.add(profile)
    }
  }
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
          if (byPath.has(lexicalKey)) {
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
          const scanned = { name: firefoxProfileDisplayName(dir), directory: id, folder }
          byPath.set(lexicalKey, scanned)
          usedIds.add(id)
          folders.push(scanned)
        }
      }
    }

    if (!duplicateLocation && !(rootMissing && location.iniDir === location.profilesRoot)) {
      iniDirsToRead.push(location.iniDir)
    }
  }

  // Pass 2: collect registered profiles. A case-only match on Windows needs a file identity check.
  const pending = new Map<string, FirefoxIniProfile>()
  const registeredPaths = isWin32 ? new Set<string>() : undefined
  for (const iniDir of iniDirsToRead) {
    const registered = await readProfilesIniFromDir(iniDir, fsApi)
    registered.sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
    for (const profile of registered) {
      const lexicalKey = firefoxProfileFolderKey(profile.folder)
      const scanned = byPath.get(lexicalKey)
      if (scanned && (!isWin32 || scanned.folder === profile.folder)) {
        applyName(scanned, profile.name)
        continue
      }
      const prior = pending.get(profile.folder)
      if (prior) {
        prior.name ??= profile.name
        continue
      }
      // A case variant can point at a different share. Don't probe it just to name a consent prompt.
      if (options?.beforeAgentApproval && (scanned || registeredPaths?.has(lexicalKey))) {
        continue
      }
      registeredPaths?.add(lexicalKey)
      pending.set(profile.folder, profile)
    }
  }

  if (pending.size === 0) {
    return folders
  }

  // Lazily index scanned root realpaths (once per root, never per child dir) and lowercase basenames for alias checks.
  const rootFoldersByBasenameLower = new Map<string, string[]>()
  const indexed = new Set<DiscoveredFirefoxProfile>()
  const indexInode = async (profile: DiscoveredFirefoxProfile) => {
    if (!indexed.has(profile)) {
      indexed.add(profile)
      const inode = inodeKey(await fsApi.statPath(profile.folder))
      if (inode) {
        byInode.set(inode, profile)
      }
    }
  }
  for (const batch of scannedRootBatches) {
    const realRoot = await fsApi.realpath(batch.profilesRoot)
    const rootForChildren = realRoot && realRoot !== batch.profilesRoot ? realRoot : null
    for (const dir of batch.dirs) {
      const folder = join(batch.profilesRoot, dir)
      const scanned = byPath.get(isWin32 ? folder.toLowerCase() : folder)
      if (scanned?.folder !== folder) {
        continue
      }
      if (rootForChildren) {
        const realChild = join(rootForChildren, dir)
        byPath.set(isWin32 ? realChild.toLowerCase() : realChild, scanned)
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
  const probed = await mapWithConcurrency<FirefoxIniProfile, ProbedIniEntry>(
    [...pending.values()],
    PROBE_CONCURRENCY,
    async (profile) => {
      const stat = await fsApi.statPath(profile.folder)
      if (!stat || !stat.isDirectory()) {
        return { profile, stat: null, realFolder: profile.folder }
      }
      const realFolder = (await fsApi.realpath(profile.folder)) ?? profile.folder
      return { profile, stat, realFolder }
    }
  )

  // A junction may resolve to a registered folder with different casing on Windows.
  const directByTarget = new Map<string, FirefoxIniProfile>()
  if (isWin32) {
    for (const { profile, stat, realFolder } of probed) {
      if (stat && firefoxProfileFolderKey(profile.folder) === firefoxProfileFolderKey(realFolder)) {
        const key = inodeKey(stat) ?? realFolder
        const first = directByTarget.get(key) ?? profile
        first.name ??= profile.name
        directByTarget.set(key, first)
      }
    }
  }
  for (const entry of probed) {
    if (!entry.stat) {
      continue
    }
    const realKey = firefoxProfileFolderKey(entry.realFolder)
    const entryInode = inodeKey(entry.stat)
    const existing =
      byPath.get(realKey) ??
      byPath.get(firefoxProfileFolderKey(entry.profile.folder)) ??
      (entryInode && byInode.get(entryInode))
    if (existing) {
      // Windows can enable case-sensitive directories. A folded spelling alone cannot prove identity.
      const samePath = !isWin32 || existing.folder === entry.realFolder
      if (!samePath && entryInode && !byInode.has(entryInode)) {
        await indexInode(existing)
      }
      if (samePath || (entryInode && byInode.get(entryInode) === existing)) {
        applyName(existing, entry.profile.name)
      }
      continue
    }

    const direct =
      directByTarget.get(entryInode ?? entry.realFolder) ?? pending.get(entry.realFolder)
    if (direct && direct !== entry.profile) {
      direct.name ??= entry.profile.name
      continue
    }

    // A junction must not displace the registration that owns the saved directory ID.
    if (
      registeredPaths?.has(realKey) &&
      realKey !== firefoxProfileFolderKey(entry.profile.folder)
    ) {
      continue
    }

    // Check case-insensitive root alias matching the resolved target basename (works for any root size and symlink name).
    if (entryInode) {
      const candidates = rootFoldersByBasenameLower.get(basename(entry.realFolder).toLowerCase())
      if (candidates) {
        for (const candidate of candidates) {
          const scanned = byPath.get(firefoxProfileFolderKey(candidate))
          if (scanned) {
            await indexInode(scanned)
          }
        }
        const alias = byInode.get(entryInode)
        if (alias) {
          applyName(alias, entry.profile.name)
          continue
        }
      }
    }

    const id = firefoxCustomProfileId(entry.realFolder)
    if (usedIds.has(id)) {
      continue
    }
    const { name, folder } = entry.profile
    const added = { name: basename(folder), directory: id, folder }
    applyName(added, name)
    byPath.set(realKey, added)
    if (entryInode) {
      indexed.add(added)
      byInode.set(entryInode, added)
    }
    usedIds.add(id)
    folders.push(added)
  }

  return folders
}
