import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { claudeCustomHeadersCarryCredential } from '#shared/agent-accounts/claude/claude-custom-headers'
import { claudeSendsCustomAuthHeader } from '../structured/startup/claude-structured-init-proof'
import { asPlainRecord } from '#shared/validation/plain-record'

/** A first-party CLI with no credential and no other provider or endpoint is signed out. */
export function claudeCatalogSignedOut(
  initialization: unknown,
  settings: unknown,
  env: Readonly<Record<string, string>>
): boolean {
  const account = asPlainRecord(asPlainRecord(initialization)?.account)
  const effective = asPlainRecord(asPlainRecord(settings)?.effective)
  if (
    !account ||
    !effective ||
    account.tokenSource !== 'none' ||
    (account.apiProvider !== undefined && account.apiProvider !== 'firstParty') ||
    (account.apiKeySource && account.apiKeySource !== 'none') ||
    account.email ||
    account.subscriptionType ||
    claudeSendsCustomAuthHeader(
      settings,
      claudeCustomHeadersCarryCredential(readEnvironmentVariable(env, 'ANTHROPIC_CUSTOM_HEADERS'))
    )
  ) {
    return false
  }
  const configuredEnv = asPlainRecord(effective.env)
  const endpoint =
    configuredEnv?.ANTHROPIC_BASE_URL ?? readEnvironmentVariable(env, 'ANTHROPIC_BASE_URL')
  if (typeof endpoint === 'string' && endpoint.trim()) {
    try {
      const url = new URL(endpoint)
      return url.protocol === 'https:' && url.hostname === 'api.anthropic.com'
    } catch {
      return false
    }
  }
  return true
}
