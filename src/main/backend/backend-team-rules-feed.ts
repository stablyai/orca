import type { BackendTeamRules } from '#shared/backend/backend-team-rules-contract'
import {
  getActiveTeamProfile,
  getActiveTeamRules,
  isActiveTeamSessionUnreadable,
  onTeamCapabilitiesInvalidated
} from '../orca-profiles/cloud-auth/active-team-capabilities'

export function installBackendTeamRulesFeed(
  notifyHost: (rules: BackendTeamRules) => Promise<void>
): () => void {
  const push = (): void => {
    const rules = getActiveTeamRules()
    if (rules) {
      void notifyHost({ op: 'teamRules', profile: rules.profile, session: rules.session ?? null })
      return
    }
    if (isActiveTeamSessionUnreadable()) {
      const profile = getActiveTeamProfile()
      if (profile) {
        void notifyHost({ op: 'teamRules', profile, session: null, unreadable: true })
      }
    }
  }
  push()
  return onTeamCapabilitiesInvalidated(push)
}
