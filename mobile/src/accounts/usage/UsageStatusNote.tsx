import {
  getProviderUsageErrorMessage,
  getProviderUsageStatusLabel,
  type UsageStatusCopySource
} from '../../../../src/shared/agent-usage/status-copy/usage-error-copy'
import { formatRateLimitUserFacingError } from '../../../../src/shared/agent-usage/status-copy/rate-limit-user-facing-error'
import type { ProviderRateLimits } from '../accounts-snapshot'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'
// The decoded snapshot leaves usageMetadata untyped; read only the strings the copy needs.
function readStatusCopySource(limits: ProviderRateLimits): UsageStatusCopySource {
  const metadata: unknown = limits.usageMetadata
  if (typeof metadata !== 'object' || metadata === null) {
    return { provider: limits.provider, error: limits.error }
  }
  const failureKind =
    'failureKind' in metadata && typeof metadata.failureKind === 'string'
      ? metadata.failureKind
      : undefined
  const credentialSource =
    'credentialSource' in metadata && typeof metadata.credentialSource === 'string'
      ? metadata.credentialSource
      : undefined
  return {
    provider: limits.provider,
    error: limits.error,
    usageMetadata: { failureKind, credentialSource }
  }
}

/** Why a provider's usage did not refresh, in desktop's words; a status, not an alarm. */
export function UsageStatusNote({ limits }: { limits: ProviderRateLimits }) {
  const t = useMobileTranslation()
  if (!limits.error) {
    return null
  }
  // An unavailable provider shows its own reason, translated when the catalog knows it, as on desktop.
  if (limits.status === 'unavailable') {
    return (
      <Text variant="caption" tone="muted" numberOfLines={2}>
        {formatRateLimitUserFacingError(limits.error, t)}
      </Text>
    )
  }
  const source = readStatusCopySource(limits)
  const label = getProviderUsageStatusLabel(source, t)
  const message = getProviderUsageErrorMessage(source, t)
  return (
    <View>
      <Text variant="caption" weight="medium" tone="muted" numberOfLines={1}>
        {label}
      </Text>
      {message !== label ? (
        <Text variant="caption" tone="muted" numberOfLines={3}>
          {message}
        </Text>
      ) : null}
    </View>
  )
}
