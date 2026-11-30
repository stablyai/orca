import type { OrcaProfileListState } from '../../shared/orca-profiles/orca-profiles'
import {
  normalizeOrcaProfileName,
  orcaProfileInitial,
  type RenameOrcaProfileArgs
} from '../../shared/orca-profiles/orca-profile-edits'
import { loadOrCreateProfileIndex, writeProfileIndex } from './profile-index-store'
import { getOrcaProfileIndexPath, getProfileUserDataPath } from './profile-storage-paths'

/** Only the index changes: a profile's files, browser partitions and cloud link are keyed by its id. */
export function renameOrcaProfile(
  args: RenameOrcaProfileArgs,
  userDataPath = getProfileUserDataPath()
): OrcaProfileListState {
  const name = normalizeOrcaProfileName(args.name)
  if (!name) {
    throw new Error('invalid_orca_profile_name')
  }
  const index = loadOrCreateProfileIndex(userDataPath)
  if (!index.profiles.some((profile) => profile.id === args.profileId)) {
    throw new Error('unknown_orca_profile')
  }
  const profiles = index.profiles.map((profile) =>
    profile.id === args.profileId
      ? {
          ...profile,
          name,
          avatar: {
            ...profile.avatar,
            initials: orcaProfileInitial(name, profile.avatar.initials)
          },
          updatedAt: Date.now()
        }
      : profile
  )
  writeProfileIndex(getOrcaProfileIndexPath(userDataPath), { ...index, profiles })
  return { activeProfileId: index.activeProfileId, profiles }
}
