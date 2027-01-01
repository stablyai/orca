import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type { FirefoxDiscoveryFs, ScannedFirefoxRoots } from './firefox-profile-discovery'
import { inodeKey, PROBE_CONCURRENCY, type FirefoxFolderFacts } from './firefox-folder-facts'
import { firefoxPathSpelling, type FirefoxRegistrations } from './firefox-profile-labels'
import { firefoxCustomProfileIdFromKey, firefoxProfileFolderKey } from './firefox-profiles-ini'
import { basename, join } from 'node:path'

type ScannedFolders = {
  /** Spelling by folder key. */
  scannedPaths: ReadonlyMap<string, string>
  /** The same, by the key of the real path below a linked root. */
  realChildren: ReadonlyMap<string, string>
  foldersByBasenameLower: Map<string, string[]>
}

type Candidate = {
  folder: string
  realFolder: string
  inode: string | null
  key: string
}

type FoundFolder = {
  folder: string
  key: string
  real: string | null
  inode: string | null
  /** The first registration of its key. */
  first: boolean
}

/** Adds the profiles only profiles.ini knows, never a second path to a folder already listed. */
export async function addRegisteredFirefoxProfiles(
  fsApi: FirefoxDiscoveryFs,
  roots: ScannedFirefoxRoots,
  registered: FirefoxRegistrations,
  facts: FirefoxFolderFacts
): Promise<void> {
  const scanned = await indexScannedFolders(fsApi, roots, facts)
  const probed = await probeRegisteredFolders(fsApi, registered, scanned)
  const candidates = await registeredCandidates(probed, registered, scanned, facts)
  await admitCandidates(candidates, roots, scanned.foldersByBasenameLower, facts)
}

/** Real paths (one lookup per root, never per child) and lowercase basenames, for alias checks. */
async function indexScannedFolders(
  fsApi: FirefoxDiscoveryFs,
  { scannedPaths, scannedRootBatches }: ScannedFirefoxRoots,
  facts: FirefoxFolderFacts
): Promise<ScannedFolders> {
  const realChildren = new Map<string, string>()
  const foldersByBasenameLower = new Map<string, string[]>()
  for (const batch of scannedRootBatches) {
    const realRoot = await fsApi.realpath(batch.profilesRoot)
    const rootForChildren = realRoot && realRoot !== batch.profilesRoot ? realRoot : null
    for (const dir of batch.dirs) {
      const folder = join(batch.profilesRoot, dir)
      if (rootForChildren) {
        const realChild = join(rootForChildren, dir)
        facts.realPaths.set(firefoxPathSpelling(folder), firefoxPathSpelling(realChild))
        realChildren.set(firefoxProfileFolderKey(realChild), firefoxPathSpelling(folder))
      }
      const baseLower = dir.toLowerCase()
      const group = foldersByBasenameLower.get(baseLower) ?? []
      group.push(folder)
      foldersByBasenameLower.set(baseLower, group)
    }
  }
  return { scannedPaths, realChildren, foldersByBasenameLower }
}

async function probeRegisteredFolders(
  fsApi: FirefoxDiscoveryFs,
  { pending, registrations }: FirefoxRegistrations,
  { scannedPaths, realChildren }: ScannedFolders
): Promise<{ present: ReadonlySet<string>; found: FoundFolder[] }> {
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
  return { present, found: probed.filter((entry) => entry !== null) }
}

/** The found folders that aren't a scanned one, those with a settled ID and place first. */
async function registeredCandidates(
  { present, found }: { present: ReadonlySet<string>; found: readonly FoundFolder[] },
  { registrations }: FirefoxRegistrations,
  { scannedPaths, realChildren }: ScannedFolders,
  facts: FirefoxFolderFacts
): Promise<Candidate[]> {
  // Retain existing IDs and ordering before admitting previously hidden aliases.
  const external: Candidate[] = []
  const recovered: Candidate[] = []
  for (const { folder, key: folderKey, real, inode, first } of found) {
    const realFolder = real ?? folder
    const path = firefoxPathSpelling(realFolder)
    const spelling = firefoxPathSpelling(folder)
    if (real) {
      facts.realPaths.set(spelling, path)
    }
    facts.inodes.set(spelling, inode)
    const realKey = firefoxProfileFolderKey(realFolder)
    const scanned = scannedPaths.get(realKey) ?? realChildren.get(realKey)
    if (realKey !== folderKey && present.has(scanned ? path : realKey)) {
      continue
    }
    const previous = scanned ?? scannedPaths.get(folderKey)
    if (previous) {
      // Case-sensitive Windows folders can share a folded path. Require proof they differ.
      if (
        process.platform !== 'win32' ||
        !inode ||
        previous === path ||
        facts.realPaths.get(previous) === path
      ) {
        continue
      }
      const priorInode = await facts.inodeOf(previous)
      if (!priorInode || priorInode === inode) {
        continue
      }
    }
    // A verified case-sensitive sibling needs its own ID even if more siblings appear later.
    const key = previous ? `case\0${path}` : realKey
    const isSettled = !previous && first && (realKey === folderKey || !registrations.has(realKey))
    ;(isSettled ? external : recovered).push({ folder, realFolder, inode, key })
  }
  recovered.sort((a, b) => (a.realFolder < b.realFolder ? -1 : a.realFolder > b.realFolder ? 1 : 0))
  return external.concat(recovered)
}

async function admitCandidates(
  candidates: readonly Candidate[],
  { folders, usedIds }: ScannedFirefoxRoots,
  foldersByBasenameLower: Map<string, string[]>,
  facts: FirefoxFolderFacts
): Promise<void> {
  const seenInodes = new Set<string>()
  for (const { folder, realFolder, inode, key } of candidates) {
    if (inode && seenInodes.has(inode)) {
      continue
    }

    // Check case-insensitive root alias matching the resolved target basename (works for any root size and symlink name).
    if (inode) {
      const base = basename(realFolder).toLowerCase()
      const sameName = foldersByBasenameLower.get(base) ?? []
      foldersByBasenameLower.delete(base)
      for (const scannedFolder of sameName) {
        const scannedInode = await facts.inodeOf(scannedFolder)
        if (scannedInode) {
          seenInodes.add(scannedInode)
        }
      }
      if (seenInodes.has(inode)) {
        continue
      }
    }

    const id = firefoxCustomProfileIdFromKey(key)
    if (usedIds.has(id)) {
      continue
    }
    if (inode) {
      seenInodes.add(inode)
    }
    usedIds.add(id)
    folders.push({ name: basename(folder), directory: id, folder })
  }
}
