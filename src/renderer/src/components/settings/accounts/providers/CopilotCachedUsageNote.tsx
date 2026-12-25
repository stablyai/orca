import { useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatRateLimitUserFacingError } from '../../../../../../shared/agent-usage/status-copy/rate-limit-user-facing-error'

/** Says why the Copilot usage above it did not refresh. */
export function CopilotCachedUsageNote({
  usage
}: {
  usage: ProviderRateLimits
}): React.JSX.Element | null {
  const t = useTranslate()
  const reason = formatRateLimitUserFacingError(usage.error, t)
  if (!reason) {
    return null
  }
  if (usage.usageMetadata?.refreshNeedsGhSetup) {
    return <p className="text-xs text-muted-foreground">{reason}</p>
  }
  return (
    <p className="text-xs text-destructive">
      {t(
        'auto.components.settings.CopilotAccountsSection.staleUsage',
        'Last known usage — the latest refresh failed: {{reason}}',
        { reason }
      )}
    </p>
  )
}
