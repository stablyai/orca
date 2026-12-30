import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { accountUsageDiagnostics } from '#shared/agent-usage/rate-limits/account-usage-diagnostics'
import { getProviderDisplayName } from '#shared/agent-usage/display/usage-provider-windows'
import { isUsageWaitingForCli } from '#shared/agent-usage/status-copy/usage-waiting-for-cli'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'

export function AccountUsageDiagnosticDetails({
  limits
}: {
  limits: ProviderRateLimits | null
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const { observedAt, failure, creditsEmpty } = accountUsageDiagnostics(limits)
  const failureLabel =
    failure && limits && isUsageWaitingForCli(limits)
      ? t('accounts.usageRead.updatesOnRun', 'Updates the next time {{agent}} runs.', {
          agent: getProviderDisplayName(limits.provider)
        })
      : failure === 'rate-limited'
        ? t('accounts.usageDiagnostics.rateLimited', 'The provider is limiting usage checks (429).')
        : failure === 'missing-credentials' || failure === 'stale-token'
          ? t('accounts.usageDiagnostics.signedOut', 'Sign-in is missing or has expired.')
          : failure === 'network'
            ? t('accounts.usageDiagnostics.network', 'Could not reach the provider.')
            : failure === 'server'
              ? t(
                  'accounts.usageDiagnostics.server',
                  'The provider could not complete the usage check.'
                )
              : failure
                ? t('accounts.usageDiagnostics.failed', 'Usage check failed.')
                : null
  return (
    <div className="space-y-1 text-muted-foreground">
      <div>
        {observedAt === null
          ? t('accounts.usageDiagnostics.noReading', 'No confirmed usage reading for this account.')
          : t('accounts.usageDiagnostics.observedAt', 'Last measured {{time}}', {
              time: new Date(observedAt).toLocaleString(locale, {
                dateStyle: 'medium',
                timeStyle: 'short'
              })
            })}
      </div>
      {failureLabel && <div>{failureLabel}</div>}
      {creditsEmpty && (
        <div>
          {t('accounts.usageDiagnostics.creditsEmpty', 'Reported extra credit balance is zero.')}
        </div>
      )}
    </div>
  )
}
