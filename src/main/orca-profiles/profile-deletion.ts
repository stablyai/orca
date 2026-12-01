import { rename, rm } from 'node:fs/promises'
import type {
  OrcaProfileListState,
  OrcaProfileSummary
} from '../../shared/orca-profiles/orca-profiles'
import { orcaProfileDeleteBlockedReason } from '../../shared/orca-profiles/orca-profile-edits'
import { writeRollingFileBackup } from '../filesystem/rolling-file-backup'
import { loadOrCreateProfileIndex, writeProfileIndex } from './profile-index-store'
import {
  getOrcaProfileDirectory,
  getOrcaProfileIndexPath,
  getProfileUserDataPath
} from './profile-storage-paths'
import { recoverPendingProfileProjectMoves } from './project-transfer/profile-project-move-intent'

export type DeleteOrcaProfileOptions = {
  userDataPath?: string
  openedThisRunProfileIds?: readonly string[]
  /** Folders outside the profile directory that only this profile owns; removed once the profile is gone. */
  listBrowserStorageDirectories?: (profileId: string, profileDirectory: string) => Promise<string[]>
}

/**
 * Removes a profile and the data Orca keeps for it. Project folders and worktrees are not touched,
 * and terminals of the profile that still run in the daemon are not stopped: nothing attributes a
 * daemon session to a profile yet.
 */
export async function deleteOrcaProfile(
  profileId: string,
  options: DeleteOrcaProfileOptions = {}
): Promise<OrcaProfileListState> {
  const userDataPath = options.userDataPath ?? getProfileUserDataPath()
  const profileDirectory = getOrcaProfileDirectory(profileId, userDataPath)
  // Read before the profile's files go: its route partitions are only named in them.
  const browserStorageDirectories =
    (await options.listBrowserStorageDirectories?.(profileId, profileDirectory)) ?? []

  // No await from the index read to its write: another handler's create or switch between them
  // would be lost or would hand this delete the active profile.
  const index = loadOrCreateProfileIndex(userDataPath)
  const profile = index.profiles.find((candidate) => candidate.id === profileId)
  if (!profile) {
    throw new Error('unknown_orca_profile')
  }
  const blockedReason = orcaProfileDeleteBlockedReason(
    profile,
    index.activeProfileId,
    options.openedThisRunProfileIds ?? []
  )
  if (blockedReason) {
    throw new Error(`orca_profile_delete_blocked_${blockedReason}`)
  }
  // A project move cut short settles while both of its profiles still exist; one that cannot refuses the delete.
  recoverPendingProfileProjectMoves(userDataPath, profileId)
  const profiles = index.profiles.filter((candidate) => candidate.id !== profileId)
  const indexPath = getOrcaProfileIndexPath(userDataPath)
  writeProfileIndex(indexPath, { ...index, profiles })
  // writeProfileIndex backed up the index it replaced, which still lists this profile. Refresh the
  // backup so recovery never brings the deleted profile back; the existence check in recovery is the fallback.
  try {
    writeRollingFileBackup(indexPath, `${indexPath}.bak`)
  } catch (error) {
    console.warn('[orca-profiles] Could not refresh the index backup after a delete:', error)
  }

  // One rename takes the whole directory or none of it, so a locked file cannot leave half a profile behind.
  const retiredDirectory = `${profileDirectory}.deleted-${Date.now()}`
  const leftovers = [...browserStorageDirectories]
  try {
    await rename(profileDirectory, retiredDirectory)
    leftovers.push(retiredDirectory)
  } catch (error) {
    // ENOENT: a profile that was never opened has no directory.
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      restoreProfileToIndex(profile, userDataPath)
      throw error
    }
  }
  await Promise.all(
    leftovers.map((directory) =>
      rm(directory, { recursive: true, force: true }).catch((error) => {
        console.warn(
          `[orca-profiles] Deleted profile left ${directory} behind:`,
          error instanceof Error ? error.message : String(error)
        )
      })
    )
  )
  return { activeProfileId: index.activeProfileId, profiles }
}

function restoreProfileToIndex(profile: OrcaProfileSummary, userDataPath: string): void {
  // Re-read: a profile created while the rename was pending must survive the restore.
  const current = loadOrCreateProfileIndex(userDataPath)
  if (current.profiles.some((candidate) => candidate.id === profile.id)) {
    return
  }
  writeProfileIndex(getOrcaProfileIndexPath(userDataPath), {
    ...current,
    profiles: [...current.profiles, profile]
  })
}
