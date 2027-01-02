import {
  getActiveTeamRules,
  isActiveManagedAuthBlocked
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { allowsCloudAnnouncements } from '#shared/announcements/announcement-policy'

export function allowsPublicFeed(): boolean {
  const rules = getActiveTeamRules()
  if (isActiveManagedAuthBlocked() || !rules) {
    return false
  }
  const { profile, session } = rules
  return (
    !profile.cloud ||
    (!!session &&
      session.identity?.cloudProfileId === profile.cloud.cloudProfileId &&
      allowsCloudAnnouncements(session.capabilities))
  )
}
