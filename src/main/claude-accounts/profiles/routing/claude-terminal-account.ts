import { getClaudeProfileRouter } from './claude-profile-installed-router'
import { checkClaudeTarget } from '../../../claude/structured/launch/claude-launch-account'
import { claudeProfileMissing } from './claude-profile-launch-errors'
import { claudeUsesNonSubscriptionAuth } from '../../../rate-limits/providers/claude/claude-non-subscription-auth'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import { overlayEnvironmentVariables } from '../../../../shared/shell/launch/environment-overlay'

import {
  CLAUDE_PINNED_CONFIG_DIR_ENV,
  CLAUDE_SESSION_ACCOUNT_ID_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'

export async function prepareClaudeTerminalAccount(
  accountId: string,
  launchEnv?: Record<string, string>
): Promise<Record<string, string>> {
  const router = getClaudeProfileRouter()
  const account = router?.savedAccount(accountId)
  if (
    !router ||
    !account ||
    account.managedAuthRuntime === 'wsl' ||
    account.signedOutAt !== undefined
  ) {
    throw claudeProfileMissing()
  }
  const home = await router.prepareAccount(accountId, 'launch')
  await checkClaudeTarget(
    { accountId, current: () => router === getClaudeProfileRouter() },
    router,
    { route: 'managed', accountId, home }
  )
  const inherited = Object.fromEntries(
    Object.entries({ ...process.env, ...(await hostShellEnvironment(true)) }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined
    )
  )
  if (
    await claudeUsesNonSubscriptionAuth(
      home,
      overlayEnvironmentVariables(inherited, launchEnv, process.platform)
    )
  ) {
    throw new Error('A session account cannot override external Anthropic credentials.')
  }
  return {
    CLAUDE_CONFIG_DIR: home,
    [CLAUDE_PINNED_CONFIG_DIR_ENV]: home,
    [CLAUDE_SESSION_ACCOUNT_ID_ENV]: accountId,
    CLAUDE_CODE_OAUTH_TOKEN: ''
  }
}
