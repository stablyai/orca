import React, { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { runWithFinally } from '@/lib/run-with-finally'
import type {
  ProviderRateLimits,
  RuntimeTargetUsageProvider
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { canRefreshProviderUsage } from './usage-row-actions'
import { UsageRowActionItem } from './UsageRowActionItem'

type ProviderId = ProviderRateLimits['provider']

type RemoteRefresh = (
  displayedAccounts?: readonly RuntimeTargetUsageProvider[],
  refreshProvider?: ProviderId
) => Promise<void>

export function useProviderUsageRefresh({
  canRefresh,
  isAllRefreshing,
  refreshRemote,
  refreshLocal
}: {
  canRefresh: boolean
  isAllRefreshing: boolean
  refreshRemote: RemoteRefresh | null
  refreshLocal: (provider: ProviderId) => Promise<void>
}) {
  const mountedRef = useRef(true)
  const [refreshingProviders, setRefreshingProviders] = useState<ReadonlySet<ProviderId>>(
    () => new Set()
  )
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const handleRefreshProvider = async (provider: ProviderId): Promise<void> => {
    if (!canRefresh || refreshingProviders.has(provider) || !canRefreshProviderUsage(provider)) {
      return
    }
    setRefreshingProviders((current) => new Set(current).add(provider))
    const accounts = provider === 'claude' || provider === 'codex' ? [provider] : undefined
    const run = () => (refreshRemote ? refreshRemote(accounts, provider) : refreshLocal(provider))
    await runWithFinally(
      () =>
        Promise.resolve(run()).catch((error) => {
          console.error(`Failed to refresh ${provider} usage:`, error)
        }),
      () => {
        if (mountedRef.current) {
          setRefreshingProviders((current) => {
            const next = new Set(current)
            return next.delete(provider) ? next : current
          })
        }
      }
    )
  }
  const isProviderRefreshing = (provider: ProviderId, status?: ProviderRateLimits['status']) =>
    isAllRefreshing || refreshingProviders.has(provider) || status === 'fetching'
  return { handleRefreshProvider, isProviderRefreshing }
}

function useRefreshActionCopy(
  providerName: string,
  isRefreshing: boolean
): { label: string; tooltip: string } {
  const t = useTranslate()
  const label = t(
    'auto.components.status.bar.UsageRosterPanel.refreshProvider',
    'Refresh {{provider}} usage',
    { provider: providerName }
  )
  const tooltip = isRefreshing
    ? t('auto.components.status.bar.UsageRosterPanel.refreshing', 'Refreshing…')
    : label
  return { label, tooltip }
}

function RefreshIcon({ isRefreshing }: { isRefreshing: boolean }): React.JSX.Element {
  return (
    <RefreshCw
      className={cn('size-3', isRefreshing && 'animate-spin motion-reduce:animate-none')}
    />
  )
}

export function UsageRefreshButton({
  providerName,
  isRefreshing,
  onRefresh
}: {
  providerName: string
  isRefreshing: boolean
  onRefresh: () => void
}): React.JSX.Element {
  const { label, tooltip } = useRefreshActionCopy(providerName, isRefreshing)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          className="size-5"
          disabled={isRefreshing}
          aria-label={label}
          onClick={onRefresh}
        >
          <RefreshIcon isRefreshing={isRefreshing} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

/** A roster row's Refresh, as its own menu item beside the row. */
export function UsageRefreshRowAction({
  providerName,
  isRefreshing,
  onRefresh
}: {
  providerName: string
  isRefreshing: boolean
  onRefresh: () => void
}): React.JSX.Element {
  const { label, tooltip } = useRefreshActionCopy(providerName, isRefreshing)
  return (
    <UsageRowActionItem
      actionKey="refresh"
      label={label}
      tooltip={tooltip}
      pending={isRefreshing}
      onActivate={onRefresh}
      icon={<RefreshIcon isRefreshing={isRefreshing} />}
    />
  )
}
