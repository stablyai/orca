import type { AgentSessionAccountKind } from '#shared/agent-session/failures/agent-session-availability'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getClaudeProfileRouter } from '../profiles/routing/claude-profile-installed-router'
import { isHostManagedClaudeAccount } from './environment'
import { getSelectedClaudeAccountIdForTarget } from '../selection/runtime-selection'

/** Label sign-in failures without changing inherited Anthropic authentication. */
export type ClaudeStructuredAuthPolicy = {
  account: Exclude<AgentSessionAccountKind, 'bundled'>
}

/** Structured Claude runs a native local child, so use the host account selection. */
export function claudeStructuredAuthPolicyForSettings(
  settings: Partial<
    Pick<
      GlobalSettings,
      | 'claudeManagedAccounts'
      | 'activeClaudeManagedAccountId'
      | 'activeClaudeManagedAccountIdsByRuntime'
    >
  >
): ClaudeStructuredAuthPolicy {
  // Use the same fallback decision as terminals when the router is installed.
  const router = getClaudeProfileRouter()
  const managed = router
    ? router.routesToAccount()
    : isHostManagedClaudeAccount(
        settings.claudeManagedAccounts,
        getSelectedClaudeAccountIdForTarget(settings, { runtime: 'host' })
      )
  return { account: managed ? 'managed' : 'system' }
}
