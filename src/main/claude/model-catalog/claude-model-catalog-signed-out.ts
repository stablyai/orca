import { record } from '../structured/launch/claude-structured-model-catalog'

/** A first-party CLI with no credential and no other provider or endpoint is signed out. */
export function claudeCatalogSignedOut(
  initialization: unknown,
  settings: unknown,
  env: Readonly<Record<string, string>>
): boolean {
  const account = record(record(initialization)?.account)
  const effective = record(record(settings)?.effective)
  if (
    !account ||
    !effective ||
    account.tokenSource !== 'none' ||
    (account.apiProvider !== undefined && account.apiProvider !== 'firstParty') ||
    (account.apiKeySource && account.apiKeySource !== 'none') ||
    account.email ||
    account.subscriptionType
  ) {
    return false
  }
  const configuredEnv = record(effective.env)
  const endpoint = configuredEnv?.ANTHROPIC_BASE_URL ?? env.ANTHROPIC_BASE_URL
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

/** Whether Claude reaches a non-Anthropic provider or gateway, which takes no first-party login.
 *  Claude's settings env outranks the launch env's endpoint, as in `claudeCatalogSignedOut`. */
export function claudeReachesCustomEndpoint(
  initialization: unknown,
  settings: unknown,
  launchBaseUrl: string | undefined
): boolean {
  const account = record(record(initialization)?.account)
  if (account?.apiProvider !== undefined && account.apiProvider !== 'firstParty') {
    return true
  }
  const settingsEnv = record(record(record(settings)?.effective)?.env)
  const endpoint = settingsEnv?.ANTHROPIC_BASE_URL ?? launchBaseUrl
  if (typeof endpoint !== 'string' || !endpoint.trim()) {
    return false
  }
  try {
    const url = new URL(endpoint)
    return !(url.protocol === 'https:' && url.hostname === 'api.anthropic.com')
  } catch {
    return true
  }
}
