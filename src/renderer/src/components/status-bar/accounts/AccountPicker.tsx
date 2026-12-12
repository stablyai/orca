import React, { useImperativeHandle, useRef, useState } from 'react'
import { History, Laptop, Loader2, RefreshCw, Search, Server, Settings2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getUsageOwnerHostScope } from '../usage/use-owner-usage-rate-limits'
import { ProviderRail, supportsAccounts } from './ProviderRail'
import { getUsageProviderAccountsSectionId } from '../usage/usage-provider-settings-target'
import { UsageOptionsMenu } from '../usage/UsageOptionsMenu'
import { isOwnerNotSetUpPlaceholder } from '../usage/owner-usage-rate-limits'
import { ClaudeSwitcherMenu } from './ClaudeSwitcherMenu'
import { CodexSwitcherMenu } from './CodexSwitcherMenu'
import { AntigravitySwitcherMenu } from './AntigravitySwitcherMenu'
import { ProviderUsage, type PickerView } from './AccountPickerGroup'

type ProviderId = ProviderRateLimits['provider']
export type AccountPickerHandle = {
  focusSearch: () => boolean
  clearSearch: () => boolean
}

type PickerProps = {
  ref: React.Ref<AccountPickerHandle>
  provider: ProviderId | null | undefined
  onProviderChange: (provider: ProviderId) => void
  controller: PickerView['controller']
}

function PickerProvider({
  p,
  picker
}: {
  p: ProviderRateLimits
  picker: PickerView
}): React.JSX.Element | null {
  const { ownerUsage } = picker.controller
  if (
    ownerUsage.owner &&
    !ownerUsage.remoteUnreachable &&
    !isOwnerNotSetUpPlaceholder(p) &&
    !p.usageMetadata?.unverifiableOwner
  ) {
    if (p.provider === 'codex') {
      return <CodexSwitcherMenu codex={p} ownerUsage={ownerUsage} picker={picker} />
    }
    if (p.provider === 'claude') {
      return <ClaudeSwitcherMenu claude={p} ownerUsage={ownerUsage} picker={picker} />
    }
    if (p.provider === 'antigravity') {
      return <AntigravitySwitcherMenu antigravity={p} ownerUsage={ownerUsage} picker={picker} />
    }
  }
  return picker.query || picker.selected === p.provider ? (
    <ProviderUsage provider={p} picker={picker} />
  ) : null
}

export function AccountPicker({
  ref,
  controller,
  provider,
  onProviderChange
}: PickerProps): React.JSX.Element {
  const t = useTranslate()
  const {
    usageMachine,
    rosterProviders,
    remoteOwner,
    anyFetching,
    isRefreshing,
    handleRefresh,
    handleUsageDetails,
    handleOpenProviderAccounts
  } = controller
  const active = rosterProviders.find((p) => p.provider === provider) ?? rosterProviders[0]
  const selected = active?.provider
  const managed = selected && supportsAccounts(selected)
  const [search, setSearch] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const query = search.trim()
  // Refreshes can change quota order while someone is reaching for a row.
  const [order] = useState(() => rosterProviders.map((p) => p.provider))
  const providers = [...rosterProviders].sort(
    (a, b) => order.indexOf(a.provider) - order.indexOf(b.provider)
  )
  const picker = { controller, query, selected }
  useImperativeHandle(
    ref,
    () => ({
      focusSearch() {
        field.current?.focus({ preventScroll: true })
        return !!field.current
      },
      clearSearch() {
        setSearch('')
        content.current?.scrollTo(0, 0)
        return Boolean(search)
      }
    }),
    [search]
  )
  const showRail = rosterProviders.length > 1 && !query
  const available = !!getUsageOwnerHostScope(remoteOwner)
  const refreshing = anyFetching || isRefreshing
  const refreshLabel = t('auto.components.status.bar.StatusBar.c8857b40f7', 'Refresh usage data')
  const placeholder = t('accounts.picker.search', 'Search all providers and accounts')
  const clearLabel = t('accounts.picker.clear', 'Clear search')
  function clear(): void {
    setSearch('')
    content.current?.scrollTo(0, 0)
    field.current?.focus()
  }
  function navigate(e: React.KeyboardEvent<HTMLDivElement>): void {
    if (
      e.defaultPrevented ||
      e.nativeEvent.isComposing ||
      !(e.target instanceof Node) ||
      !e.currentTarget.contains(e.target)
    ) {
      return
    }
    if (e.repeat && e.key === 'Enter') {
      e.preventDefault()
      return
    }
    const fromSearch = e.target === field.current
    if (
      !fromSearch &&
      !(e.target instanceof HTMLElement && e.target.hasAttribute('data-account-choice'))
    ) {
      return
    }
    const rows = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>(
        '[data-account-choice]:enabled:not([aria-disabled="true"])'
      )
    )
    if (!rows.length) {
      return
    }
    if (fromSearch && e.key === 'Enter') {
      e.preventDefault()
      rows[0].focus()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const index = e.target instanceof HTMLButtonElement ? rows.indexOf(e.target) : -1
      const next = e.key === 'ArrowDown' ? index + 1 : fromSearch ? rows.length - 1 : index - 1
      ;(rows[next] ?? field.current)?.focus()
    }
  }
  return (
    <div
      className="flex h-[384px] min-h-0 flex-col text-[13px] @max-[472px]/picker:h-[450px] has-[[data-many-accounts]]:h-[524px]"
      onKeyDown={navigate}
    >
      <div className="shrink-0 space-y-2 border-b px-3 pt-2 pb-3">
        <div className="flex items-center gap-1">
          <h3 className="mr-auto shrink-0 text-sm font-semibold">
            {query || managed
              ? t('accounts.picker.title', 'Switch account')
              : t('auto.components.status.bar.UsageRosterPanel.title', 'Usage')}
          </h3>
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            {remoteOwner ? (
              <Server className="size-3.5 shrink-0" />
            ) : (
              <Laptop className="size-3.5 shrink-0" />
            )}
            <span className="truncate">{usageMachine.shownLabel ?? remoteOwner?.label}</span>
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost-muted-inset"
                size="icon-toolbar"
                disabled={!available || refreshing}
                aria-label={refreshLabel}
                onClick={() => void handleRefresh()}
              >
                {refreshing ? (
                  <Loader2 className="size-3.5 motion-safe:animate-spin" />
                ) : (
                  <RefreshCw className="size-3.5" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {refreshLabel}
            </TooltipContent>
          </Tooltip>
          <UsageOptionsMenu
            machine={usageMachine}
            mode={controller.statusBarUsageMode}
            onModeChange={controller.setStatusBarUsageMode}
          />
        </div>
        {(managed || rosterProviders.length > 1 || query) && (
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
            <Input
              data-account-search=""
              ref={field}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                content.current?.scrollTo(0, 0)
              }}
              autoComplete="off"
              spellCheck={false}
              placeholder={placeholder}
              aria-label={placeholder}
              variant="sidebarSearch"
              inset="leadingIcon"
              adornment="trailing"
              focusFeedback="border"
              className="h-8"
            />
            {search && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    data-clear-account-search=""
                    aria-label={clearLabel}
                    onClick={clear}
                    className="absolute right-1"
                  >
                    <X />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {clearLabel}
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col @min-[472px]/picker:flex-row">
        {showRail && (
          <ProviderRail
            picker={picker}
            providers={providers}
            onProviderChange={(p) => {
              content.current?.scrollTo(0, 0)
              onProviderChange(p)
            }}
          />
        )}
        <div
          ref={content}
          className="scrollbar-sleek min-h-0 min-w-0 flex-1 scroll-pt-9 space-y-3 overflow-y-auto p-2"
        >
          {providers.map((p) => (
            <PickerProvider key={p.provider} p={p} picker={picker} />
          ))}
          {query && (
            <div className="hidden flex-col items-center gap-2 py-6 only:flex">
              <span role="status" className="text-sm text-muted-foreground">
                {t('accounts.picker.emptySearch', 'No matching accounts')}
              </span>
              <Button variant="outline" size="toolbar" onClick={clear}>
                {clearLabel}
              </Button>
            </div>
          )}
          {!rosterProviders.length && (
            <p role="status" className="p-4 text-center text-muted-foreground">
              {t('auto.components.status.bar.UsageRosterPanel.noUsageData', 'No usage data')}
            </p>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2 border-t p-2">
        <Button
          variant="ghost-inset"
          size="toolbar"
          disabled={!available}
          onClick={() =>
            handleOpenProviderAccounts(
              !query && selected && getUsageProviderAccountsSectionId(selected) ? selected : null
            )
          }
        >
          <Settings2 className="size-3.5" />
          {t('accounts.picker.manage', 'Manage accounts')}
        </Button>
        <Button
          variant="ghost-inset"
          size="toolbar"
          disabled={!available}
          onClick={handleUsageDetails}
          className="min-w-0 shrink"
        >
          <History className="size-3.5" />
          <span className="truncate">{t('accounts.picker.history', 'Usage history')}</span>
        </Button>
      </div>
    </div>
  )
}
