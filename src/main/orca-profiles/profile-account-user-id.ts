import type { BotLinkOwner } from '../../shared/bot-link-owners'
import { loadOrCreateProfileIndex } from './profile-index-store'

/** The account a given profile is signed in as; never the active profile's. */
export function profileAccountOwner(profileId: string, userDataPath: string): BotLinkOwner | null {
  const cloud = loadOrCreateProfileIndex(userDataPath).profiles.find(
    (profile) => profile.id === profileId
  )?.cloud
  return cloud ? { userId: cloud.userId, ...(cloud.email ? { email: cloud.email } : {}) } : null
}
