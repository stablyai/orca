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

type ProviderId = ProviderRateLimits['provider']

export function rowActionStopProps(enabled: boolean): {
  onPointerDown?: React.PointerEventHandler
  onPointerUp?: React.PointerEventHandler
  onKeyDown?: React.KeyboardEventHandler
} {
  if (!enabled) {
    return {}
  }
  return {
    onPointerDown: (event) => event.stopPropagation(),
    onPointerUp: (event) => event.stopPropagation(),
    onKeyDown: (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.stopPropagation()
      }
    }
  }
}

export function useProviderUsageRefresh({
  canRefresh,
  isAllRefreshing,
  refreshRemote,
  refreshLocal
}: {
  canRefresh: boolean
  isAllRefreshing: boolean
  refreshRemote:
    | ((
        displayedAccounts?: readonly RuntimeTargetUsageProvider[],
        refreshProvider?: ProviderId
      ) => Promise<void>)
    | null
  refreshLocal: (provider: ProviderId) => Promise<void>
}): {
  handleRefreshProvider: (provider: ProviderId) => Promise<void>
  isProviderRefreshing: (provider: ProviderId, status?: ProviderRateLimits['status']) => boolean
} {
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
    await runWithFinally(
      () =>
        Promise.resolve(
          refreshRemote
            ? refreshRemote(
                provider === 'claude' || provider === 'codex' ? [provider] : undefined,
                provider
              )
            : refreshLocal(provider)
        ).catch((error) => {
          console.error(`Failed to refresh ${provider} usage:`, error)
        }),
      () => {
        if (mountedRef.current) {
          setRefreshingProviders((current) => {
            const next = new Set(current)
            next.delete(provider)
            return next.size === current.size ? current : next
          })
        }
      }
    )
  }
  const isProviderRefreshing = (
    provider: ProviderId,
    status?: ProviderRateLimits['status']
  ): boolean => isAllRefreshing || refreshingProviders.has(provider) || status === 'fetching'
  return { handleRefreshProvider, isProviderRefreshing }
}

export function UsageRefreshButton({
  providerName,
  isRefreshing,
  onRefresh,
  stopRowEvents = false
}: {
  providerName: string
  isRefreshing: boolean
  onRefresh: () => void
  stopRowEvents?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = t(
    'auto.components.status.bar.UsageRosterPanel.refreshProvider',
    'Refresh {{provider}} usage',
    { provider: providerName }
  )
  const tooltip = isRefreshing
    ? t('auto.components.status.bar.UsageRosterPanel.refreshing', 'Refreshing…')
    : label
  const stopProps = rowActionStopProps(stopRowEvents)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="inline-flex shrink-0"
          onPointerDown={stopProps.onPointerDown}
          onPointerUp={stopProps.onPointerUp}
          onClick={
            stopRowEvents
              ? (event) => {
                  event.preventDefault()
                  event.stopPropagation()
                }
              : undefined
          }
        >
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            className="size-5"
            disabled={isRefreshing}
            aria-label={label}
            onKeyDown={stopProps.onKeyDown}
            onClick={(event) => {
              if (stopRowEvents) {
                event.preventDefault()
                event.stopPropagation()
              }
              onRefresh()
            }}
          >
            <RefreshCw
              className={cn('size-3', isRefreshing && 'animate-spin motion-reduce:animate-none')}
            />
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}
