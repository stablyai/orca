import { isFirefoxCustomProfileId } from '#shared/browser/import/firefox-profile-labels'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import {
  applyFirefoxProfileNames,
  firefoxPathSpelling,
  readFirefoxRegistrations
} from './firefox-profile-labels'
import { FirefoxFolderFacts, inodeKey, PROBE_CONCURRENCY } from './firefox-folder-facts'
import { addRegisteredFirefoxProfiles } from './firefox-registered-profiles'
import { join, resolve } from 'node:path'
import {
  errnoCode,
  firefoxCustomProfileId,
  firefoxInstallLocations,
  firefoxProfileDisplayName,
  firefoxProfileFolderKey,
  firefoxProfileSortRank
} from './firefox-profiles-ini'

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

export type ScannedFirefoxRoots = Awaited<ReturnType<typeof scanFirefoxRoots>>

async function scanFirefoxRoots(fsApi: FirefoxDiscoveryFs) {
  const isWin32 = process.platform === 'win32'
  const folders: DiscoveredFirefoxProfile[] = []
  const usedIds = new Set<string>()
  const scannedPaths = new Map<string, string>()
  const seenRootInodes = new Set<string>()
  const scannedRootBatches: { profilesRoot: string; dirs: string[] }[] = []
  const iniDirsToRead: string[] = []
  let firstScannedRoot: string | null = null

  // Scan all roots first so registration aliases can match across locations.
  for (const location of firefoxInstallLocations()) {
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

  return { folders, usedIds, scannedPaths, scannedRootBatches, iniDirsToRead }
}

/** Windows: a name registered under another case of a scanned folder's path. */
async function nameCaseVariants(
  folders: readonly DiscoveredFirefoxProfile[],
  names: Map<string, string>,
  facts: FirefoxFolderFacts
): Promise<void> {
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
      const inode = await facts.inodeOf(path)
      return inode && inode === (await facts.inodeOf(folder)) ? { folder, name } : null
    }
  )
  for (const match of matches) {
    if (match && !names.has(match.folder)) {
      names.set(match.folder, match.name)
    }
  }
}

export async function discoverFirefoxProfilesWithFs(
  fsApi: FirefoxDiscoveryFs
): Promise<DiscoveredFirefoxProfile[]> {
  const roots = await scanFirefoxRoots(fsApi)
  const { folders } = roots
  if (roots.iniDirsToRead.length === 0) {
    return folders
  }
  const scannedCount = folders.length
  const registered = await readFirefoxRegistrations(fsApi, roots.iniDirsToRead, roots.scannedPaths)
  const { names } = registered
  const facts = new FirefoxFolderFacts(fsApi)
  if (registered.pending.size > 0) {
    await addRegisteredFirefoxProfiles(fsApi, roots, registered, facts)
  }
  if (process.platform === 'win32' && names.size > 0) {
    await nameCaseVariants(folders, names, facts)
  }
  applyFirefoxProfileNames(folders, scannedCount, names, facts.realPaths, facts.inodes)
  return folders
}
