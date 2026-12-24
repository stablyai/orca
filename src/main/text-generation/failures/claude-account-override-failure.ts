import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  CLAUDE_OVERRIDING_CREDENTIALS,
  claudeAccountOverrideText
} from '../../claude-accounts/runtime-auth/claude-account-override'
import {
  claudeLaunchExternalAuth,
  claudeRoutesElsewhere
} from '../../claude/structured/startup/claude-external-auth'
import { CLAUDE_INJECTED_CONFIG_DIR_ENV } from '../../../shared/agent-accounts/claude/claude-profile-routing'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import type { InternalTextGenerationResult } from '../source-control-text-generation-types'

type Environment = Readonly<Record<string, string | undefined>>

function overriddenAccountText(env: Environment): string | null {
  const credential = CLAUDE_OVERRIDING_CREDENTIALS.find((name) =>
    readEnvironmentVariable(env, name)?.trim()
  )
  const home = readEnvironmentVariable(env, CLAUDE_INJECTED_CONFIG_DIR_ENV)
  if (
    !credential ||
    !home ||
    readEnvironmentVariable(env, 'CLAUDE_CONFIG_DIR') !== home ||
    claudeRoutesElsewhere({ launch: claudeLaunchExternalAuth(env) })
  ) {
    return null
  }
  const router = getClaudeProfileRouter()
  const account = router?.savedAccounts().find(({ id }) => router.accountHome(id) === home)
  return account ? claudeAccountOverrideText(credential, account.email) : null
}

/** A one-shot Claude run makes no start report, so its failure names the credential it ran on. */
export function withClaudeAccountOverrideReason(
  result: InternalTextGenerationResult,
  env: Environment | undefined
): InternalTextGenerationResult {
  if (
    result.success ||
    (result.errorCode !== 'cliFailed' && result.errorCode !== 'cliFailedWithDetail')
  ) {
    return result
  }
  const reason = env && overriddenAccountText(env)
  if (!reason) {
    return result
  }
  // Uncoded, as the coded sentence a client translates has no place for the reason.
  const { errorCode: _code, errorParams: _params, errorDetail: _detail, ...failure } = result
  const separator = /[.!?]$/.test(result.error) ? ' ' : '. '
  return { ...failure, error: `${result.error}${separator}${reason}` }
}
