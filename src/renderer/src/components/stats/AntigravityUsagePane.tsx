import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { resolveAccountOwner } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import { useAppStore } from '../../store'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { DEFAULT_AI_VAULT_SESSION_LIMIT } from '../right-sidebar/ai-vault/session-list/ai-vault-session-limit'
import { useAiVaultSessionRefresh } from '../right-sidebar/ai-vault/scanning/ai-vault-session-refresh'
import { AntigravitySessionUsage } from './AntigravitySessionUsage'
import { formatUpdatedAt } from './usage-formatters'
import { normalizeUsagePercentageDisplay } from '../../../../shared/agent-usage/display/usage-percentage-display'
import { Button } from '../ui/button'
import { ProviderPanel } from '../status-bar/usage/provider-usage-panel'
import {
  AntigravityUnreadUsage,
  antigravityUnreadStatusResolver
} from '../status-bar/accounts/AntigravityUnreadUsage'
import { useAccountOwnerUsage } from '../status-bar/usage/use-owner-usage-rate-limits'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getOptionalEmailAccountPrimaryLabel } from '../../../../shared/agent-accounts/managed-account-display-names'

const ALL_WORKSPACES: readonly string[] = []

export function AntigravityUsagePane({
  target,
  hostName
}: {
  target: RuntimeClientTarget
  hostName: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const local = useAppStore((state) => state.rateLimits)
  const environments = useAppStore((state) => state.runtimeEnvironments)
  const fetchRateLimits = useAppStore((state) => state.fetchRateLimits)
  const refreshProviderUsage = useAppStore((state) => state.refreshProviderUsage)
  const usagePercentageDisplay = normalizeUsagePercentageDisplay(
    useAppStore((state) => state.usagePercentageDisplay)
  )
  const owner = resolveAccountOwner(target, environments)
  const { rateLimits, refreshRemote } = useAccountOwnerUsage(owner, local, hostName, {
    includeAntigravity: true
  })
  const [refreshing, setRefreshing] = useState(false)
  const localTarget = target.kind === 'local'
  const sessionScan = useAiVaultSessionRefresh(
    ALL_WORKSPACES,
    target.kind === 'environment' ? toRuntimeExecutionHostId(target.environmentId) : 'local',
    DEFAULT_AI_VAULT_SESSION_LIMIT,
    false,
    'antigravity'
  )

  useEffect(() => {
    if (localTarget) {
      void fetchRateLimits()
    }
  }, [fetchRateLimits, localTarget])

  const active = rateLimits.antigravity
  const accounts = active?.usageMetadata?.unverifiableOwner
    ? []
    : (rateLimits.antigravityAccounts ?? [])
  const activeAccount = accounts.find((account) => account.active)
  const unreadStatusFor = antigravityUnreadStatusResolver(rateLimits.inactiveAntigravityReads)
  const providerLabel = t('auto.lib.agent.catalog.691dd11789', 'Antigravity')
  const currentReading = active ?? activeAccount?.rateLimits ?? null
  const refreshLabel = t('auto.components.stats.UsageOverviewPane.ca6bc5fded', 'Refresh')

  const refresh = (): void => {
    setRefreshing(true)
    const request = refreshRemote
      ? refreshRemote(undefined, 'antigravity')
      : refreshProviderUsage('antigravity')
    void Promise.allSettled([request, sessionScan.refresh({ force: true })]).then(() =>
      setRefreshing(false)
    )
  }

  return (
    <section className="space-y-3" data-testid="antigravity-usage-pane">
      <div className="rounded-lg border border-border/60 bg-card/30 p-4">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h4 className="text-sm font-semibold text-foreground">{providerLabel}</h4>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={refreshLabel}
            disabled={
              refreshing || active?.status === 'fetching' || (!refreshRemote && !localTarget)
            }
            onClick={refresh}
          >
            <RefreshCw className={refreshing ? 'size-3.5 animate-spin' : 'size-3.5'} />
          </Button>
        </div>
        {activeAccount ? (
          <p className="mb-3 truncate text-xs text-muted-foreground">
            {getOptionalEmailAccountPrimaryLabel(activeAccount, providerLabel)}
          </p>
        ) : null}
        {currentReading?.updatedAt ? (
          <p className="mb-3 text-xs text-muted-foreground">
            {formatUpdatedAt(currentReading.updatedAt, t, locale)}
          </p>
        ) : null}
        <ProviderPanel
          p={currentReading}
          embedded
          usagePercentageDisplay={usagePercentageDisplay}
        />
      </div>
      {accounts
        .filter((account) => !account.active)
        .map((account) => (
          <div
            key={account.accountId}
            className="rounded-lg border border-border/60 bg-card/30 p-4"
          >
            <h4 className="mb-2 truncate text-sm font-medium text-foreground">
              {getOptionalEmailAccountPrimaryLabel(account, providerLabel)}
            </h4>
            {account.rateLimits ? (
              <ProviderPanel
                p={account.rateLimits}
                usagePercentageDisplay={usagePercentageDisplay}
              />
            ) : rateLimits.inactiveAntigravityReads ? (
              <AntigravityUnreadUsage status={unreadStatusFor(account.accountId) ?? undefined} />
            ) : null}
          </div>
        ))}
      <AntigravitySessionUsage scan={sessionScan} />
    </section>
  )
}
