import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { withoutInheritedClaudeConfigDir } from './claude-config-dir-pin'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../lifecycle/claude-structured-acquisition-message'

/** A capacity-selected launch must not re-read the host's default-account pointer. */
export async function pinnedClaudeAccountRecipe(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  home: string
): Promise<ClaudeAccountRecipe> {
  if (!router) {
    throw new Error('Claude capacity routing requires an account router.')
  }
  if (CLAUDE_NON_SUBSCRIPTION_ENV.some((key) => env[key]?.trim())) {
    throw new Error(
      'Capacity routing cannot use an API key, token override, or alternate billing endpoint. Remove the Claude authentication override first.'
    )
  }
  const clean = withoutInheritedClaudeConfigDir(env)
  delete clean[CLAUDE_PROFILE_POINTER_ENV]
  delete clean[CLAUDE_INJECTED_CONFIG_DIR_ENV]
  for (const key of Object.keys(env)) {
    delete env[key]
  }
  Object.assign(env, clean)
  if (home === router.systemDefaultHome()) {
    const configDir = router.userConfigDir() ?? null
    if (configDir) {
      env.CLAUDE_CONFIG_DIR = configDir
    }
    return { route: 'system', home, configDir }
  }
  const accountId = claudeCapacityAccountId(router, home)
  if (!accountId) {
    throw new Error('The selected Claude capacity account was removed.')
  }
  env.CLAUDE_CONFIG_DIR = home
  return { route: 'managed', accountId, home }
}

export function claudeCapacityAccountId(
  router: ClaudeProfileRouter,
  home: string
): string | undefined {
  return router
    .managedAccounts()
    .find(
      (account) => account.managedAuthRuntime !== 'wsl' && router.accountHome(account.id) === home
    )?.id
}
