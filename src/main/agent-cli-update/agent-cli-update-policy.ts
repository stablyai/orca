import {
  needsAgentCliUpdateChoice,
  effectiveAgentCliUpdateMode
} from '../../shared/updater/agent-cli-update-mode'
import {
  getActiveAgentCliPolicy,
  getActivePolicyRefreshState,
  getActiveTeamCapabilities,
  isActiveManagedAuthBlocked
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { managesUpdates } from '../../shared/orca-profiles/orca-cloud-team-policy'
import type { AgentCliUpdateSettings } from './agent-cli-own-install'

export function canPromptForAgentCliUpdates(
  settings: AgentCliUpdateSettings,
  policy = getActiveAgentCliPolicy()
): boolean {
  if (policy !== 'member' || !needsAgentCliUpdateChoice(settings)) {
    return false
  }
  const state = getActivePolicyRefreshState()
  return (
    state !== 'member' &&
    state !== 'governed' &&
    !isActiveManagedAuthBlocked() &&
    !managesUpdates(getActiveTeamCapabilities()?.teamPolicy)
  )
}

export function shouldCheckAgentCliUpdates(settings: AgentCliUpdateSettings): boolean {
  const policy = getActiveAgentCliPolicy()
  return (
    effectiveAgentCliUpdateMode(settings, policy) !== 'off' ||
    canPromptForAgentCliUpdates(settings, policy)
  )
}
