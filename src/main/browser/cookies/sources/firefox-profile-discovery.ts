import { basename, join, resolve } from 'node:path'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import {
  errnoCode,
  firefoxCustomProfileId,
  firefoxInstallLocations,
  firefoxProfileDisplayName,
  firefoxProfileFolderKey,
  firefoxProfileSortRank,
  isFirefoxCustomProfileId,
  readProfilesIniFromDir,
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
  const byPath = new Map<string, DiscoveredFirefoxProfile>()
  const byInode = new Map<string, DiscoveredFirefoxProfile>()
  type Label = { name: string; rank: number }
  const named = new Map<DiscoveredFirefoxProfile, number>()
  const applyName = (profile: DiscoveredFirefoxProfile, label?: Label) => {
    if (label && label.rank < (named.get(profile) ?? Infinity)) {
      profile.name = label.name
      named.set(profile, label.rank)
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

  // A case variant can lead to a different share. Never probe it just to find a label.
  const spelling = (path: string) =>
    isWin32 ? path.replace(/^[a-z]:/, (drive) => drive.toUpperCase()) : path
  const pending = new Map<string, FirefoxIniProfile>()
  const names = new Map<string, Label>()
  for (const iniDir of iniDirsToRead) {
    const registered = await readProfilesIniFromDir(iniDir, fsApi)
    registered.sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
    for (const profile of registered) {
      const lexicalKey = firefoxProfileFolderKey(profile.folder)
      const scanned = byPath.get(lexicalKey)
      const exact = spelling(profile.folder)
      if (profile.name && !names.has(exact)) {
        names.set(exact, { name: profile.name, rank: names.size })
      }
      if (scanned) {
        if (profile.name && spelling(scanned.folder) === exact) {
          applyName(scanned, { name: profile.name, rank: -1 })
        }
      } else if (!pending.has(lexicalKey)) {
        pending.set(lexicalKey, profile)
      }
    }
  }

  if (pending.size === 0) {
    return folders
  }

  // Lazily index scanned root realpaths (once per root, never per child dir) and lowercase basenames for alias checks.
  const rootFoldersByBasenameLower = new Map<string, string[]>()
  const resolved = new Map<DiscoveredFirefoxProfile, string>()
  const indexed = new Map<DiscoveredFirefoxProfile, string | null>()
  const indexInode = async (profile: DiscoveredFirefoxProfile) => {
    if (!indexed.has(profile)) {
      const inode = inodeKey(await fsApi.statPath(profile.folder))
      indexed.set(profile, inode)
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
        resolved.set(scanned, spelling(realChild))
        byPath.set(isWin32 ? realChild.toLowerCase() : realChild, scanned)
      }
      const baseLower = dir.toLowerCase()
      const sameBasename = rootFoldersByBasenameLower.get(baseLower) ?? []
      sameBasename.push(folder)
      rootFoldersByBasenameLower.set(baseLower, sameBasename)
    }
  }

  // Probe external entries concurrently with bounded parallelism off the main event loop, then merge in order.
  const probed = await mapWithConcurrency(
    [...pending.values()],
    PROBE_CONCURRENCY,
    async (profile) => {
      const stat = await fsApi.statPath(profile.folder)
      if (!stat || !stat.isDirectory()) {
        return { profile, stat: null, realFolder: profile.folder }
      }
      const realFolder = await fsApi.realpath(profile.folder)
      const label =
        names.get(spelling(profile.folder)) ??
        (realFolder ? names.get(spelling(realFolder)) : undefined)
      return { profile, stat, realFolder, label }
    }
  )

  const directByPath = new Map(
    probed.map((entry) => [firefoxProfileFolderKey(entry.profile.folder), entry])
  )
  // Another spelling of the same directory may have resolved even if this one disappeared.
  const canonical = new Map<string, string>()
  for (const { stat, realFolder } of probed) {
    const inode = inodeKey(stat)
    if (inode && realFolder && !canonical.has(inode)) {
      canonical.set(inode, realFolder)
    }
  }
  for (const entry of probed) {
    if (!entry.stat) {
      continue
    }
    const entryInode = inodeKey(entry.stat)
    const verified = entry.realFolder ?? (entryInode && canonical.get(entryInode))
    const realFolder = verified ?? entry.profile.folder
    // A matching inode can recover the real path even when this registration could not resolve it.
    const target = spelling(realFolder)
    const registered = names.get(target)
    if (verified && registered && spelling(entry.profile.folder) === target) {
      entry.label = { name: registered.name, rank: -1 }
    }
    const realKey = firefoxProfileFolderKey(realFolder)
    const existing =
      (entryInode && byInode.get(entryInode)) ??
      byPath.get(realKey) ??
      byPath.get(firefoxProfileFolderKey(entry.profile.folder))
    if (existing) {
      // Windows can enable case-sensitive directories. A folded spelling alone cannot prove identity.
      const samePath =
        !isWin32 || spelling(existing.folder) === target || resolved.get(existing) === target
      if (!samePath && entryInode && !byInode.has(entryInode)) {
        await indexInode(existing)
      }
      if (samePath || (entryInode && byInode.get(entryInode) === existing)) {
        applyName(existing, entry.label)
        continue
      }
      if (!entryInode || !indexed.get(existing)) {
        continue
      }
    }

    // A junction must not displace the registration that owns the saved directory ID.
    const direct = directByPath.get(realKey)
    if (
      entry.realFolder &&
      direct &&
      direct !== entry &&
      (direct.stat || spelling(direct.profile.folder) !== spelling(realFolder))
    ) {
      if (
        entry.label &&
        entry.label.rank < (direct.label?.rank ?? Infinity) &&
        direct.stat &&
        (direct.realFolder === realFolder || (entryInode && inodeKey(direct.stat) === entryInode))
      ) {
        direct.label = entry.label
      }
      continue
    }

    if (entryInode) {
      const candidates = rootFoldersByBasenameLower.get(basename(realFolder).toLowerCase())
      if (candidates) {
        for (const candidate of candidates) {
          const scanned = byPath.get(firefoxProfileFolderKey(candidate))
          if (scanned) {
            await indexInode(scanned)
          }
        }
        const alias = byInode.get(entryInode)
        if (alias) {
          applyName(alias, entry.label)
          continue
        }
      }
    }

    // A sibling can verify a label, but cannot change the ID saved for this registration.
    const id = firefoxCustomProfileId(entry.realFolder ?? entry.profile.folder)
    if (usedIds.has(id)) {
      continue
    }
    const { folder } = entry.profile
    const added = { name: basename(folder), directory: id, folder }
    applyName(added, entry.label)
    resolved.set(added, spelling(realFolder))
    if (!byPath.has(realKey)) {
      byPath.set(realKey, added)
    }
    if (entryInode) {
      indexed.set(added, entryInode)
      byInode.set(entryInode, added)
    }
    usedIds.add(id)
    folders.push(added)
  }

  return folders
}
