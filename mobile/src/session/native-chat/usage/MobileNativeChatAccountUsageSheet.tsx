// `/usage` on the phone: the desktop card's account and usage windows for this chat's Codex account.
import { useEffect, useState } from 'react'
import type { AgentSessionAccountUsage } from '../../../../../src/shared/agent-session/lifecycle/accounts/agent-session-account-usage'
import { agentSessionUsageAccountLabel } from '../../../../../src/shared/agent-session/lifecycle/accounts/agent-session-usage-account-label'
import { ProviderUsageWindows } from '../../../accounts/ProviderUsageWindows'
import { UsageStatusNote } from '../../../accounts/usage/UsageStatusNote'
import { useNow } from '../../../hooks/use-now'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { Button } from '../../../ui/components/Button'
import { Sheet } from '../../../ui/components/Sheet'
import { SheetHeader } from '../../../ui/components/sheet-header'
import { Text } from '../../../ui/components/Text'
import { ActivityIndicator, View } from '../../../ui/primitives'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import type { MobileStructuredAccountUsage } from './use-mobile-structured-account-usage'

function unavailableMessage(
  result: Exclude<AgentSessionAccountUsage, { status: 'ok' }>,
  t: Translate
): string {
  if (result.status === 'failed') {
    return t('components.native-chat.usage.failed', 'Codex usage couldn’t be loaded. Try again.')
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
  usage,
  open,
  onClose
}: {
  usage: MobileStructuredAccountUsage
  open: boolean
  onClose: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <Sheet
      visible={open}
      onClose={onClose}
      header={
        <SheetHeader
          kind="picker"
          title={t('components.native-chat.usage.title', 'Codex usage')}
          onClose={onClose}
          closeLabel={t('common.close', 'Close')}
        />
      }
    >
      <AccountUsageBody usage={usage} />
    </Sheet>
  )
}

/** Mounted only while the sheet shows, so each opening reads afresh and a closed sheet ticks no clock. */
function AccountUsageBody({ usage }: { usage: MobileStructuredAccountUsage }): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const now = useNow()
  const [result, setResult] = useState<AgentSessionAccountUsage | null>(null)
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
    <View className="gap-2 px-4 pt-2 pb-4">
      {result === null ? (
        <View className="flex-row items-center gap-2">
          <ActivityIndicator size="small" color={colors.mutedForeground} />
          <Text variant="footnote" tone="muted">
            {t('components.native-chat.usage.loading', 'Loading Codex usage…')}
          </Text>
        </View>
      ) : result.status === 'ok' ? (
        <>
          <Text variant="footnote" tone="muted">
            {t('components.native-chat.usage.account', 'Account used by this chat')}
          </Text>
          <Text weight="medium" numberOfLines={1}>
            {agentSessionUsageAccountLabel(result.account, t)}
          </Text>
          <ProviderUsageWindows limits={result.rateLimits} now={now} />
          <UsageStatusNote limits={result.rateLimits} />
        </>
      ) : (
        <Text tone="muted">{unavailableMessage(result, t)}</Text>
      )}
      {result?.status === 'failed' ? (
        <Button
          label={t('components.native-chat.usage.retry', 'Retry')}
          variant="secondary"
          className="self-start"
          onPress={() => setReads((count) => count + 1)}
        />
      ) : null}
    </View>
  )
}
