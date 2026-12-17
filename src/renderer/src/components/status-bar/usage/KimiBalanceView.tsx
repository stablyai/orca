import { useKimiRefresh } from './use-kimi-refresh'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'
import { UsageRow } from './UsageRosterPanel'
import { UsageRefreshButton } from './UsageRefreshButton'
import { UsageDisplayToggle } from './usage-meter'
import { ProviderPanel } from './provider-usage-panel'
import { PrepaidBalanceDetails } from './PrepaidBalanceDetails'
import { useNow } from '@/lib/window-activity/use-now'
import { money, useStale } from './KimiChip'
import { RefreshCw } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import type { KimiBalance } from '../../../../../shared/agent-usage/kimi-api'

/** Local presentation only. The Kimi logo is shared with Code, never the refresh action or the usage store. */
export function useKimiPresentation(balance?: KimiBalance | null): ProviderRateLimits {
  const stale = useStale(balance)
  const entry = balance?.entry
  return {
    provider: 'kimi',
    session: null,
    weekly: null,
    monthly: null,
    status: 'ok',
    error: null,
    updatedAt: balance?.updatedAt ?? 0,
    prepaidBalance:
      entry &&
      !stale &&
      [entry.total, entry.toppedUp, entry.granted].every((v) => v === 0 || Math.abs(v) >= 0.01)
        ? { available: entry.total > 0, entries: [entry] }
        : undefined
  }
}

export function KimiMenu({
  balance,
  mode,
  display
}: {
  balance: KimiBalance
  mode: StatusBarUsageMode
  display: UsagePercentageDisplay
}) {
  const t = useTranslate()
  const name = t('kimiApi.title', 'Kimi API')
  const view = useKimiPresentation(balance)
  const now = useNow(60_000, true)
  const manual = useKimiRefresh(balance.preferenceRevision, balance.updatedAt)
  const { busy, refresh } = manual
  const stale = useStale(balance)
  const statusLabel = balance.entry
    ? stale
      ? t('kimiApi.stale', 'Stale')
      : money(balance.entry.total, t)
    : balance.error || manual.error
      ? '!'
      : '—'
  return (
    <ProviderDetailsMenu
      asSubmenu
      provider={null}
      ariaLabel={name}
      triggerContent={
        <UsageRow
          displayName={name}
          p={view}
          mode={mode}
          display={display}
          now={now}
          state={{ kind: 'usage', statusLabel }}
          showSignInAction={false}
          isRefreshing={busy}
          onRefresh={!view.prepaidBalance ? refresh : undefined}
        />
      }
      topContent={
        <div className="p-2" data-kimi-details="">
          {view.prepaidBalance ? (
            <>
              <ProviderPanel
                p={view}
                displayName={name}
                usagePercentageDisplay={display}
                headerAction={<UsageDisplayToggle asMenuItem />}
                refreshButton={
                  <UsageRefreshButton providerName={name} isRefreshing={busy} onRefresh={refresh} />
                }
              />
              {balance.entry && balance.entry.toppedUp < 0 && (
                <p className="text-xs text-destructive">
                  {t('kimiApi.cashDebt', 'Cash debt')} {money(balance.entry.toppedUp, t)}
                </p>
              )}
            </>
          ) : (
            <KimiBalanceDetails balance={balance} manual={manual} />
          )}
          <KimiRefreshError error={manual.error} />
        </div>
      }
    />
  )
}

type ManualRefresh = ReturnType<typeof useKimiRefresh>

export function KimiRefreshError({ error }: Pick<ManualRefresh, 'error'>) {
  const t = useTranslate()
  return error ? (
    <p role="alert" className="text-xs text-destructive">
      {error === 'stale'
        ? t('kimiApi.refreshSkipped', 'Settings changed. Refresh the balance again.')
        : t('kimiApi.localError', 'Local connection failed')}
    </p>
  ) : null
}

export function KimiBalanceView({ balance }: { balance: KimiBalance }) {
  const manual = useKimiRefresh(balance.preferenceRevision, balance.updatedAt)
  return (
    <>
      <KimiBalanceDetails balance={balance} manual={manual} />
      <KimiRefreshError error={manual.error} />
    </>
  )
}

export function KimiBalanceDetails({
  balance,
  manual,
  inSettings = false
}: {
  balance: KimiBalance
  manual: ManualRefresh
  inSettings?: boolean
}) {
  const locale = useIntlLocale()
  const t = useTranslate()
  const failed = !!manual.error
  const { busy, refresh } = manual
  const { entry, error, retryAt, updatedAt } = balance
  const message = {
    unauthorized: t('kimiApi.unauthorized', 'Key rejected. Replace it.'),
    forbidden: t('kimiApi.forbidden', 'Access denied'),
    limited: t('kimiApi.limited', 'Rate limited. Retry after'),
    service: t('kimiApi.service', 'Service unavailable'),
    network: t('kimiApi.network', 'Network error or timeout'),
    invalid: t('kimiApi.invalid', 'Invalid balance response'),
    storage: t('kimiApi.storage', 'Local encrypted key unavailable')
  }
  const stale = useStale(balance) || failed
  const view = useKimiPresentation(balance)
  if (
    view.prepaidBalance &&
    entry &&
    !failed &&
    entry.toppedUp >= 0 &&
    [entry.granted, entry.toppedUp].every((value) => value === 0 || value >= 0.01)
  ) {
    return (
      <div className="space-y-2 py-2 text-xs">
        <PrepaidBalanceDetails balance={view.prepaidBalance} />
        {!inSettings && (
          <Button variant="outline" size="xs" disabled={busy} onClick={refresh}>
            <RefreshCw className={busy ? 'size-3 animate-spin' : 'size-3'} />
            {t('kimiApi.refresh', 'Refresh balance')}
          </Button>
        )}
      </div>
    )
  }
  return (
    <div className="space-y-1 py-2 text-xs tabular-nums" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="whitespace-nowrap font-medium">
          {t('kimiApi.region', 'Kimi API · CN account')}
        </span>
        <span className="ml-auto whitespace-nowrap font-medium">
          {entry ? (
            <>
              {stale ? t('kimiApi.last', 'Last balance') : t('kimiApi.available', 'Available')}{' '}
              {money(entry.total, t)}
            </>
          ) : (
            '—'
          )}
        </span>
        {!inSettings && balance.configured && (
          <Button variant="outline" size="xs" disabled={busy} onClick={refresh}>
            <RefreshCw className={busy ? 'size-3 animate-spin' : 'size-3'} />
            {t('kimiApi.refresh', 'Refresh balance')}
          </Button>
        )}
      </div>
      {entry && (
        <>
          <div className="flex flex-wrap gap-x-3 text-muted-foreground">
            <span className={entry.toppedUp < 0 ? 'text-destructive' : undefined}>
              {entry.toppedUp < 0 ? t('kimiApi.cashDebt', 'Cash debt') : t('kimiApi.cash', 'Cash')}{' '}
              {money(entry.toppedUp, t)}
            </span>
            <span>
              {t('kimiApi.vouchers', 'Vouchers')} {money(entry.granted, t)}
            </span>
            {entry.total === 0 && !stale && (
              <span className="text-destructive">{t('kimiApi.zero', 'No funds')}</span>
            )}
          </div>
          {updatedAt !== null && (
            <p className="text-muted-foreground">
              {stale
                ? t('kimiApi.lastSuccess', 'Stale · last success')
                : t('kimiApi.updated', 'Updated')}{' '}
              {new Date(updatedAt).toLocaleString(locale)}
            </p>
          )}
        </>
      )}
      {error && (
        <p className="text-destructive">
          {message[error]} {retryAt && new Date(retryAt).toLocaleString(locale)}
        </p>
      )}
      {!entry && !error && !failed && (
        <p className="text-muted-foreground">
          {t('kimiApi.pending', 'No query yet. Select Refresh balance.')}
        </p>
      )}
    </div>
  )
}
