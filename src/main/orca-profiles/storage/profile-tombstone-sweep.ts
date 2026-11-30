import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { readProfileIndex } from '../profile-index-store'
import { getOrcaProfileIndexPath, getOrcaProfilesDirectory } from '../profile-storage-paths'

// `<profile id>.deleted-<ms timestamp>`, the name deleteOrcaProfile renames a profile directory to
// before removing it. Profile ids never contain a dot, so the id part is unambiguous.
const TOMBSTONE_PATTERN = /^([A-Za-z0-9][A-Za-z0-9_-]{0,127})\.deleted-\d+$/

/**
 * Finishes removing profiles whose delete was cut short between the rename and the recursive
 * remove (crash, power loss, a locked file). The profile is already out of the index by then, so
 * nothing else would ever touch what is left. Only real directories named exactly like a tombstone
 * and whose profile is not in the index are removed; symlinks are skipped and never followed.
 * Best-effort: never throws, returns the directories it removed.
 */
export async function sweepDeletedProfileTombstones(userDataPath: string): Promise<string[]> {
  const swept: string[] = []
  try {
    // Without a readable index there is no way to tell a dead profile from a live one.
    const index = readProfileIndex(getOrcaProfileIndexPath(userDataPath))
    if (!index) {
      return swept
    }
    const liveProfileIds = new Set(index.profiles.map((profile) => profile.id))
    const profilesDirectory = getOrcaProfilesDirectory(userDataPath)
    const entries = await readdir(profilesDirectory, { withFileTypes: true })
    for (const entry of entries) {
      const profileId = TOMBSTONE_PATTERN.exec(entry.name)?.[1]
      if (!profileId || !entry.isDirectory() || liveProfileIds.has(profileId)) {
        continue
      }
      try {
        await rm(join(profilesDirectory, entry.name), { recursive: true, force: true })
        swept.push(entry.name)
        console.info(`[orca-profiles] Finished removing deleted profile data ${entry.name}`)
      } catch (error) {
        console.warn(
          `[orca-profiles] Could not finish removing ${entry.name}:`,
          error instanceof Error ? error.message : String(error)
        )
      }
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      console.warn(
        '[orca-profiles] Could not sweep deleted profile data:',
        error instanceof Error ? error.message : String(error)
      )
    }
  }
  return swept
}
