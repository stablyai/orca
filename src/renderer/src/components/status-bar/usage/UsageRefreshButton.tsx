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

export function handleUsageRosterTab(event: React.KeyboardEvent<HTMLDivElement>): void {
  if (
    !(event.target instanceof HTMLElement) ||
    event.key !== 'Tab' ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    !event.currentTarget.contains(event.target)
  ) {
    return
  }
  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>(
      ':is(button:not([tabindex="-1"]), [role="menuitem"]):not(:disabled):not([data-disabled])'
    )
  )
  const index = items.indexOf(event.target)
  if (index === -1) {
    return
  }
  event.preventDefault()
  items[(index + (event.shiftKey ? -1 : 1) + items.length) % items.length].focus()
}

export function stopRowKeyDown(enabled: boolean): React.KeyboardEventHandler | undefined {
  return enabled
    ? (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.stopPropagation()
        }
      }
    : undefined
}

export function RowActionGuard({
  enabled,
  children,
  onPointerDown,
  onPointerUp,
  onClick,
  ...props
}: React.ComponentProps<'span'> & { enabled: boolean }): React.JSX.Element {
  const wrap =
    <E extends React.SyntheticEvent>(fn?: (e: E) => void, prevent = false) =>
    (e: E) => {
      if (enabled) {
        if (prevent) {
          e.preventDefault()
        }
        e.stopPropagation()
      }
      fn?.(e)
    }
  return (
    <span
      {...props}
      className={cn(
        'inline-flex shrink-0',
        enabled &&
          'focus-within:[&_button]:bg-accent focus-within:[&_button]:text-accent-foreground dark:focus-within:[&_button]:bg-accent/50'
      )}
      onPointerDown={wrap(onPointerDown)}
      onPointerUp={wrap(onPointerUp)}
      onClick={wrap(onClick, true)}
    >
      {children}
    </span>
  )
}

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
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <RowActionGuard enabled={stopRowEvents}>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-2xs"
            disabled={isRefreshing}
            aria-label={label}
            onKeyDown={stopRowKeyDown(stopRowEvents)}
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
        </RowActionGuard>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}
