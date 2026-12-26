import type { AgentSessionLiveSpend } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import { formatSwitchCostUsd } from '#shared/native-chat/model-switch-cost'
import { formatContextTokenCount } from '#shared/native-chat/native-chat-context-usage-summary'
import { Badge } from '@/components/ui/badge'
import { useTranslate, type Translate } from '@/i18n/use-translate'

function billingKindLabel(spend: AgentSessionLiveSpend, t: Translate): string {
  switch (spend.billingKind) {
    case 'api_key':
      return t('components.native-chat.contextUsage.billingApiKey', 'API key')
    case 'subscription':
      return t('components.native-chat.contextUsage.billingSubscription', 'Subscription')
    case 'unknown':
      return t('components.native-chat.contextUsage.billingUnknown', 'Billing unknown')
  }
}

function hasValidUsdSpend(spend: AgentSessionLiveSpend): spend is AgentSessionLiveSpend & {
  costUsd: number
} {
  return spend.costUsd !== null && !spend.costUnavailable
}

export function compactSpendTriggerText(spend: AgentSessionLiveSpend, t: Translate): string {
  const requests = t('components.native-chat.contextUsage.shortRequestCount', '{{count}} req', {
    count: spend.requestCount
  })
  if (spend.billingKind === 'subscription') {
    return `${t('components.native-chat.contextUsage.shortSubscription', 'Plan')} · ${requests}`
  }
  if (hasValidUsdSpend(spend)) {
    return `${formatSwitchCostUsd(spend.costUsd)} · ${requests}`
  }
  return `${requests} · ${t('components.native-chat.contextUsage.costShortUnavailable', 'cost n/a')}`
}

export function NativeChatSessionSpendSection({
  spend,
  standalone = false
}: {
  spend: AgentSessionLiveSpend
  standalone?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const validUsd = hasValidUsdSpend(spend)
  const hasIoTokens = spend.inputTokens > 0 || spend.outputTokens > 0
  const hasCacheTokens = spend.cacheReadTokens > 0 || spend.cacheWriteTokens > 0
  return (
    <div
      className={
        standalone ? 'space-y-1.5 text-xs' : 'mt-3 space-y-1.5 border-t border-border pt-3 text-xs'
      }
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-foreground">
          {t('components.native-chat.contextUsage.sessionSpendTitle', 'Session spend')}
        </span>
        <Badge variant="outline" className="text-3xs">
          {billingKindLabel(spend, t)}
        </Badge>
      </div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-muted-foreground">
          {t('components.native-chat.contextUsage.runningCostLabel', 'Running cost')}
        </span>
        <span className="tabular-nums text-foreground">
          {spend.billingKind === 'subscription' && (!validUsd || spend.costUsd === 0)
            ? t('components.native-chat.contextUsage.includedInPlan', 'Included in plan')
            : validUsd
              ? formatSwitchCostUsd(spend.costUsd)
              : t('components.native-chat.contextUsage.costUnavailable', 'Unavailable')}
        </span>
      </div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-muted-foreground">
          {t('components.native-chat.contextUsage.requestsLabel', 'Requests')}
        </span>
        <span className="tabular-nums text-muted-foreground">{spend.requestCount}</span>
      </div>
      {hasIoTokens ? (
        <>
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-muted-foreground">
              {t('components.native-chat.contextUsage.inputTokensLabel', 'Input tokens')}
            </span>
            <span className="tabular-nums text-muted-foreground">
              {formatContextTokenCount(spend.inputTokens)}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-muted-foreground">
              {t('components.native-chat.contextUsage.outputTokensLabel', 'Output tokens')}
            </span>
            <span className="tabular-nums text-muted-foreground">
              {formatContextTokenCount(spend.outputTokens)}
            </span>
          </div>
        </>
      ) : null}
      {hasCacheTokens || hasIoTokens ? (
        <>
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-muted-foreground">
              {t('components.native-chat.contextUsage.cacheReadLabel', 'Cache read')}
            </span>
            <span className="tabular-nums text-muted-foreground">
              {formatContextTokenCount(spend.cacheReadTokens)}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-muted-foreground">
              {t('components.native-chat.contextUsage.cacheWriteLabel', 'Cache write')}
            </span>
            <span className="tabular-nums text-muted-foreground">
              {formatContextTokenCount(spend.cacheWriteTokens)}
            </span>
          </div>
        </>
      ) : null}
      {!validUsd && spend.billingKind !== 'subscription' ? (
        <p className="text-2xs text-muted-foreground">
          {t(
            'components.native-chat.contextUsage.pricingUnavailableNote',
            'Session cost is unavailable; showing observed requests and tokens.'
          )}
        </p>
      ) : null}
    </div>
  )
}
