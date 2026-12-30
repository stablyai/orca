import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import { claudeCopyAccountEnv } from '../../claude-accounts/profiles/routing/claude-copy-account-env'
import {
  CLAUDE_NON_SUBSCRIPTION_ENV,
  isNonSubscriptionEnvInUse
} from '../../claude/structured/lifecycle/claude-structured-acquisition-message'

export function claudeNonSubscriptionEnv(env: NodeJS.ProcessEnv): boolean {
  return CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => isNonSubscriptionEnvInUse(name, env[name]))
}

export function claudeCopyHasOwnLogin(env: Readonly<Record<string, string>>): boolean {
  return (
    !!claudeCopyAccountEnv(env, undefined) ||
    claudeNonSubscriptionEnv(overlayEnvironmentVariables({}, env, process.platform))
  )
}
