import type { Translate } from '@/i18n/use-translate'
import type { BitbucketConnectionStatus } from '#shared/bitbucket/bitbucket-credentials'

const DEFAULT_API_BASE_URL = 'https://api.bitbucket.org/2.0'

/** How the host signs in to Bitbucket, in one line: method, custom URL, environment. */
export function bitbucketCredentialSummary(
  connection: BitbucketConnectionStatus | null,
  t: Translate
): string {
  // Only surface a base URL the user actually overrode; the default is noise.
  const baseUrlOverride =
    connection?.baseUrl && connection.baseUrl !== DEFAULT_API_BASE_URL ? connection.baseUrl : null
  const authModeLabel = connection?.authMode
    ? connection.authMode === 'token'
      ? t('auto.components.settings.bitbucket.integration.card.authModeToken', 'Access token')
      : t('auto.components.settings.bitbucket.integration.card.authModeBasic', 'Email & API token')
    : null
  const envLabel =
    connection?.source === 'environment'
      ? t('components.integrations.bitbucket.envSource', 'Environment variables')
      : null
  return [authModeLabel, baseUrlOverride, envLabel].filter(Boolean).join(' · ')
}
