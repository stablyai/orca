import { getProviderDisplayName } from '../../../../../src/shared/agent-usage/display/usage-provider-windows'
import { useEffect, useState } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import { usageResetTimes } from '../../../../../src/shared/agent-usage/rate-limits/without-reset-windows'
import type { AgentSessionAccountUsage } from '../../../../../src/shared/agent-session/lifecycle/accounts/agent-session-account-usage'
import { agentSessionUsageAccountLabel } from '../../../../../src/shared/agent-session/lifecycle/accounts/agent-session-usage-account-label'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { RotateCw } from 'lucide-react-native'
import { SheetSecondaryButton } from '../../../components/sheets/SheetSecondaryButton'
import { ProviderUsageWindows } from '../../../accounts/ProviderUsageWindows'
import { UsageStatusNote } from '../../../accounts/usage/UsageStatusNote'
import { useNow } from '../../../hooks/use-now'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import type { MobileStructuredAccountUsage } from './use-mobile-structured-account-usage'

function unavailableMessage(
  result: Exclude<AgentSessionAccountUsage, { status: 'ok' }>,
  provider: string,
  t: Translate
): string {
  if (result.status === 'failed') {
    return t('components.native-chat.usage.failed', "{{provider}} usage couldn't be loaded.", {
      provider
    })
  }
  return result.reason === 'codexVersion'
    ? t(
        'components.native-chat.usage.codexVersion',
        'This Codex version doesn’t report usage. Update Codex.'
      )
    : t(
        'components.native-chat.usage.apiKeyAuth',
        'Codex usage isn’t available with an API key. Sign in to Codex with a ChatGPT account to view usage.'
      )
}

export function MobileNativeChatAccountUsageSheet({
  agent,
  usage,
  open,
  onClose
}: {
  agent: string | null
  usage: MobileStructuredAccountUsage
  open: boolean
  onClose: () => void
}): React.JSX.Element {
  return (
    <BottomDrawer visible={open} onClose={onClose}>
      <AccountUsageBody
        provider={getProviderDisplayName(agent ?? 'codex')}
        usage={usage}
        onClose={onClose}
      />
    </BottomDrawer>
  )
}

/** Mounted only while the sheet shows, so each opening reads afresh and a closed sheet ticks no clock. */
function AccountUsageBody({
  provider,
  usage,
  onClose
}: {
  provider: string
  usage: MobileStructuredAccountUsage
  onClose: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [result, setResult] = useState<AgentSessionAccountUsage | null>(null)
  const now = useNow(
    30_000,
    true,
    result?.status === 'ok' ? usageResetTimes(result.rateLimits) : undefined
  )
  const [reads, setReads] = useState(0)
  useEffect(() => {
    let current = true
    setResult(null)
    void usage.read().then((read) => current && setResult(read))
    return () => {
      current = false
    }
  }, [usage, reads])
  return (
    <>
      <SheetHeader
        title={t('components.native-chat.usage.title', '{{provider}} usage', { provider })}
        onClose={onClose}
      />
      <View style={styles.body}>
        {result === null ? (
          <View style={styles.loading}>
            <ActivityIndicator size="small" color={colors.textMuted} />
            <Text style={styles.muted}>
              {t('components.native-chat.usage.loading', 'Loading {{provider}} usage…', {
                provider
              })}
            </Text>
          </View>
        ) : result.status === 'ok' ? (
          <>
            <Text style={styles.muted}>
              {t('components.native-chat.usage.account', 'Account used by this chat')}
            </Text>
            <Text style={styles.account} numberOfLines={1}>
              {agentSessionUsageAccountLabel(result.account, t, result.rateLimits.provider)}
            </Text>
            <ProviderUsageWindows limits={result.rateLimits} now={now} />
            <UsageStatusNote limits={result.rateLimits} chatUsage />
          </>
        ) : (
          <Text style={styles.message}>{unavailableMessage(result, provider, t)}</Text>
        )}
      </View>
      {result?.status === 'failed' ||
      (result?.status === 'ok' && result.rateLimits.status === 'error') ? (
        <SheetSecondaryButton
          icon={RotateCw}
          label={t('components.native-chat.usage.retry', 'Try again')}
          onPress={() => setReads((count) => count + 1)}
        />
      ) : null}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  body: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.lg,
    gap: spacing.sm
  },
  loading: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: spacing.sm
  },
  muted: {
    fontSize: typography.metaSize,
    color: colors.textMuted
  },
  account: {
    fontSize: typography.bodySize,
    fontWeight: '500' as const,
    color: colors.textPrimary
  },
  message: {
    fontSize: typography.bodySize,
    color: colors.textSecondary
  }
}))
