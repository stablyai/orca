import { Text, View } from 'react-native'
import {
  getProviderUsageErrorMessage,
  getProviderUsageStatusLabel,
  type UsageStatusCopySource
} from '../../../../src/shared/agent-usage/status-copy/usage-error-copy'
import { formatRateLimitUserFacingError } from '../../../../src/shared/agent-usage/status-copy/rate-limit-user-facing-error'
import { getEarlierReadingLabel } from '../../../../src/shared/agent-usage/status-copy/earlier-reading-copy'
import type { ProviderRateLimits } from '../accounts-snapshot'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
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
  const refreshNeedsGhSetup =
    'refreshNeedsGhSetup' in metadata && metadata.refreshNeedsGhSetup === true
  return {
    provider: limits.provider,
    error: limits.error,
    usageMetadata: { failureKind, credentialSource, refreshNeedsGhSetup }
  }
}

/** Why a provider's usage did not refresh, in desktop's words; a status, not an alarm. */
export function UsageStatusNote({
  limits,
  chatUsage
}: {
  limits: ProviderRateLimits
  chatUsage?: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  if (chatUsage && !limits.error && limits.status === 'unavailable') {
    const metadata: unknown = limits.usageMetadata
    const billed =
      metadata &&
      typeof metadata === 'object' &&
      'chatBilledMethod' in metadata &&
      metadata.chatBilledMethod
    return (
      <Text style={styles.message}>
        {billed
          ? t('components.native-chat.usage.payPerUse', 'Pay per use')
          : t('components.native-chat.usage.noQuota', "Quota isn't available for this account.")}
      </Text>
    )
  }
  if (!limits.error) {
    return null
  }
  // An unavailable provider shows its own reason, translated when the catalog knows it, as on desktop.
  if (limits.status === 'unavailable') {
    return (
      <Text style={styles.message} numberOfLines={2}>
        {formatRateLimitUserFacingError(limits.error, t)}
      </Text>
    )
  }
  const source = readStatusCopySource(limits)
  const label = getProviderUsageStatusLabel(source, t)
  const message = getProviderUsageErrorMessage(source, t)
  const earlierReading = getEarlierReadingLabel(
    { ...source, weekly: limits.weekly, updatedAt: limits.updatedAt },
    t,
    intlLocale
  )
  return (
    <View>
      {earlierReading ? <Text style={styles.message}>{earlierReading}</Text> : null}
      <Text style={styles.label} numberOfLines={1}>
        {label}
      </Text>
      {message !== label ? (
        <Text style={styles.message} numberOfLines={3}>
          {message}
        </Text>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  label: {
    ...type.meta,
    fontWeight: '500',
    color: colors.textSecondary
  },
  message: {
    ...type.meta,
    color: colors.textMuted
  }
}))
