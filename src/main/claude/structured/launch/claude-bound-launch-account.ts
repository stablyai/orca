import type { ClaudeAccountBinding } from '../../../../shared/agent-accounts/claude/claude-account-binding'
import { CLAUDE_INJECTED_CONFIG_DIR_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import {
  claudeAccountBindingUnavailable,
  claudeProfileSetupFailed
} from '../../../claude-accounts/profiles/routing/claude-profile-launch-errors'
import { claudeBoundHomeAsync } from '../../../claude-accounts/profiles/routing/claude-profile-routed-home'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { applyClaudeLaunchPreparation } from '../../../claude-accounts/runtime-auth/environment'

export type ClaudeLaunchRouter = Pick<
  ClaudeProfileRouter,
  | 'accountHome'
  | 'prepareAccount'
  | 'prepareLaunch'
  | 'savedAccount'
  | 'systemDefaultHome'
  | 'userHome'
>

/** Refuses rather than fall back to the selection, which would run the project on another account. */
export async function prepareBoundClaudeLaunch(
  router: ClaudeLaunchRouter,
  binding: ClaudeAccountBinding,
  env: Record<string, string>
): Promise<ClaudeAccountRecipe> {
  if (!router.savedAccount(binding.accountId)) {
    throw claudeAccountBindingUnavailable()
  }
  await router.prepareAccount(binding.accountId, 'launch').catch(() => {
    // Removed while it was set up: say so, since trying again cannot help.
    throw router.savedAccount(binding.accountId)
      ? claudeProfileSetupFailed()
      : claudeAccountBindingUnavailable()
  })
  const home = await claudeBoundHomeAsync(router, binding)
  applyClaudeLaunchPreparation(env, {
    provenance: `profile:${binding.accountId}`,
    envPatch: { CLAUDE_CONFIG_DIR: home, [CLAUDE_INJECTED_CONFIG_DIR_ENV]: home }
  })
  return { route: 'managed', accountId: binding.accountId, home }
}
