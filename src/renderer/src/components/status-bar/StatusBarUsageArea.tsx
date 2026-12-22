import React, { useId, useMemo, useRef } from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { Loader2, RefreshCw } from 'lucide-react'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { resolveStatusBarUsageTemplate } from '../../../../shared/status-bar/status-bar-usage-format'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from './composition/status-bar-context-menu-policy'
import { StatusBarUsageEmptyCta } from './usage/StatusBarUsageEmptyCta'
import { StatusBarUsageChangeNotices } from './usage/StatusBarUsageChangeNotices'
import { isUsageDialogTarget, isUsageOptionsMenuTarget } from './usage/status-bar-menu-handoff'
import {
  ClippedRowProviderSegment,
  ProviderSegment,
  isUsageUrgent
} from './usage/StatusBarProviderSegment'
import { UsageOverflowChip } from './usage/usage-overflow-chip'
import { useResetExpiryClock } from './usage/useResetCountdownClock'
import { currentUsageForMode, sortUsageRosterProviders } from './usage/usage-headline-sections'
import {
  usageResetTimes,
  usageSummaryWithoutResetWindows,
  withoutResetWindows
} from '../../../../shared/agent-usage/rate-limits/without-reset-windows'
import { getUsageChipDescription } from './usage/UsageErrorAlert'
import {
  USAGE_ROW_LEVELS,
  chooseUsageRowLayout,
  type UsageChipFacts,
  type UsageRowLayout
} from './composition/status-bar-usage-collapse'
import { useUsageRowWidths } from './composition/use-usage-row-widths'
import { UsageUnitLabel, usageChipShowsPercentage } from './usage/usage-unit-label'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { StatusBarUsageMode } from '../../../../shared/status-bar/status-bar-usage-mode'
import type { useStatusBarController } from './composition/use-status-bar-controller'

type StatusBarController = NonNullable<ReturnType<typeof useStatusBarController>>

// A failed menu chunk stays inside the menu's own boundary instead of reloading the window.
const StatusBarUsageMenuPanel = lazyWithPreload(
  () =>
    import('./usage/StatusBarUsageMenuPanel').then((module) => ({
      default: module.StatusBarUsageMenuPanel
    })),
  { reloadKey: 'status-bar-usage-menu', canRecover: () => false }
)

/** The status bar's usage chips, their roster popover and the refresh button. */
export function StatusBarUsageArea({
  controller
}: {
  controller: StatusBarController
}): React.JSX.Element {
  const t = useTranslate()
  const [usageAreaRef, usageWidths] = useUsageRowWidths()
  const {
    anyFetching,
    anyVisible,
    handleRefresh,
    handleUsageMenuOpenChange,
    hasVisibleUsageMeters,
    isEmptyUsageState,
    isRefreshing,
    remoteOwner,
    rosterProviders: observedProviders,
    showEmptyUsageCta,
    statusBarUsageMode,
    usageSurface,
    usageMenuFocusHandoff,
    usageMenuOpen,
    usagePercentageDisplay
  } = controller
  const now = useResetExpiryClock(observedProviders.flatMap(usageResetTimes))
  // Match the Usage popover's order so non-readings clip first.
  // Why useMemo: the hooks below stop the compiler caching this, which would redraw every measuring chip.
  const rosterProviders = useMemo(
    () =>
      sortUsageRosterProviders(observedProviders, (p) => usageSummaryWithoutResetWindows(p, now)),
    [observedProviders, now]
  )
  const levelMode = (level: number) =>
    USAGE_ROW_LEVELS[level]?.tightestOnly ? 'compact' : statusBarUsageMode
  const usageFormat = useAppStoreKey('statusBarUsageFormat')
  // Custom text can list every live limit in any mode, so its chip never uses the one-number summary.
  const showsPercentage = (p: ProviderRateLimits, mode: StatusBarUsageMode) =>
    usageChipShowsPercentage(
      resolveStatusBarUsageTemplate(usageFormat, p.provider)
        ? withoutResetWindows(p, now)
        : currentUsageForMode(p, mode, now),
      mode,
      t
    )
  const chipFacts: UsageChipFacts[] = rosterProviders.map((p) => ({
    provider: p.provider,
    urgent: isUsageUrgent(usageSummaryWithoutResetWindows(p, now)),
    percentage: [
      showsPercentage(p, levelMode(0)),
      showsPercentage(p, levelMode(1)),
      showsPercentage(p, levelMode(2))
    ]
  }))
  const usageLayout: UsageRowLayout = usageWidths
    ? chooseUsageRowLayout(usageWidths, chipFacts)
    : { level: 0, collapsed: [] }
  const usageMode = levelMode(usageLayout.level)
  const usageCompact = USAGE_ROW_LEVELS[usageLayout.level]?.compact ?? false
  const shownProviders = rosterProviders.filter((p) => !usageLayout.collapsed.includes(p.provider))
  const hiddenProviders = rosterProviders.filter((p) => usageLayout.collapsed.includes(p.provider))
  const showUnitLabel = shownProviders.some((p) => showsPercentage(p, usageMode))
  // Why: chips show errors as bare alerts, so the menu button carries their messages for keyboard users.
  const alertDescriptionId = useId()
  const alertDescription = rosterProviders
    .map((p) => getUsageChipDescription(currentUsageForMode(p, usageMode, now), t))
    .filter(Boolean)
    .join('. ')
  // Why the setting, not usageMode: the measured gap and label must not depend on the layout choice.
  const compactBar = statusBarUsageMode === 'compact'
  const usageTriggerRef = useRef<HTMLButtonElement>(null)
  const lastMenuInputWasPointerRef = useRef(false)

  // Why: usage gives way first, but keeps enough width to stay clickable; its popover holds
  // every provider. Its form is chosen from widths measured off-layout (see useUsageRowWidths).
  return (
    <div
      ref={usageAreaRef}
      data-usage-area=""
      className={cn(
        'relative flex flex-1 items-center overflow-clip [overflow-clip-margin:3px] text-[11px]',
        hasVisibleUsageMeters ? 'min-w-16' : 'min-w-0'
      )}
    >
      <div data-usage-row="" className="flex shrink-0 items-center gap-3">
        {isEmptyUsageState ? (
          showEmptyUsageCta ? (
            <StatusBarUsageEmptyCta remoteOwner={remoteOwner} />
          ) : null
        ) : usageSurface === 'menu' ? (
          <StatusBarUsageChangeNotices hasVisibleUsageMeters={hasVisibleUsageMeters}>
            <DropdownMenu
              open={usageMenuOpen}
              onOpenChange={handleUsageMenuOpenChange}
              modal={false}
            >
              <DropdownMenuTrigger asChild>
                <button
                  ref={usageTriggerRef}
                  type="button"
                  data-usage-trigger=""
                  onPointerEnter={StatusBarUsageMenuPanel.preload}
                  onFocus={StatusBarUsageMenuPanel.preload}
                  className={cn(
                    'inline-flex items-center rounded px-1 py-0.5',
                    compactBar ? 'gap-3.5' : 'gap-3'
                  )}
                  aria-label={t('auto.components.status.bar.UsageRosterPanel.title', 'Usage')}
                  aria-describedby={alertDescription ? alertDescriptionId : undefined}
                  title={remoteOwner?.label}
                >
                  {alertDescription ? (
                    <span id={alertDescriptionId} className="sr-only">
                      {alertDescription}
                    </span>
                  ) : null}
                  {showUnitLabel ? <UsageUnitLabel display={usagePercentageDisplay} /> : null}
                  {/* A picked machine with no usage still needs something to click. */}
                  {rosterProviders.length === 0 ? (
                    <span className="text-muted-foreground">
                      {t('auto.components.status.bar.UsageRosterPanel.title', 'Usage')}
                    </span>
                  ) : null}
                  {shownProviders.map((p) => (
                    <ClippedRowProviderSegment
                      key={p.provider}
                      p={p}
                      expiryNow={now}
                      compact={usageCompact}
                      display={usagePercentageDisplay}
                      mode={usageMode}
                      barMode={statusBarUsageMode}
                      hostLabel={remoteOwner?.label}
                    />
                  ))}
                  {hiddenProviders.length > 0 ? (
                    <UsageOverflowChip
                      hidden={hiddenProviders.map((p) => usageSummaryWithoutResetWindows(p, now))}
                      providerCount={rosterProviders.length}
                      display={usagePercentageDisplay}
                      hostLabel={remoteOwner?.label}
                    />
                  ) : null}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
                side="top"
                align="start"
                sideOffset={8}
                // Reserve footer height so the popover and drill-in submenus stay above the status bar.
                collisionPadding={{ top: 8, bottom: 32, left: 8, right: 8 }}
                variant="picker"
                className="w-[440px] max-w-[calc(100vw-1rem)]"
                onInteractOutside={(event) => {
                  if (isUsageDialogTarget(event.target) || isUsageOptionsMenuTarget(event.target)) {
                    event.preventDefault()
                  }
                }}
                onPointerDownOutside={(event) => {
                  if (isUsageDialogTarget(event.target) || isUsageOptionsMenuTarget(event.target)) {
                    event.preventDefault()
                    return
                  }
                  usageMenuFocusHandoff.onPointerDownOutside()
                }}
                onPointerDown={() => {
                  lastMenuInputWasPointerRef.current = true
                }}
                onKeyDown={() => {
                  lastMenuInputWasPointerRef.current = false
                }}
                onCloseAutoFocus={(event) => {
                  usageMenuFocusHandoff.onCloseAutoFocus(event)
                  const closedByPointer = lastMenuInputWasPointerRef.current
                  lastMenuInputWasPointerRef.current = false
                  if (event.defaultPrevented || !closedByPointer) {
                    return
                  }
                  // Why: Radix's restore makes Chromium draw a focus ring after a mouse pick; keep it for keyboard closes only.
                  event.preventDefault()
                  usageTriggerRef.current?.focus({ preventScroll: true, focusVisible: false })
                }}
              >
                <RecoverableRenderErrorBoundary
                  boundaryId="status-bar.usage-menu"
                  surface="overlay"
                  compact
                >
                  <StatusBarUsageMenuPanel.WithFallback
                    recoveryEnabled={false}
                    fallback={
                      <div className="flex h-9 items-center justify-center text-muted-foreground">
                        <Loader2 className="size-4 animate-spin" />
                      </div>
                    }
                    controller={controller}
                  />
                </RecoverableRenderErrorBoundary>
              </DropdownMenuContent>
            </DropdownMenu>
          </StatusBarUsageChangeNotices>
        ) : null}
        {anyVisible && !isEmptyUsageState && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                data-usage-refresh=""
                onClick={handleRefresh}
                disabled={isRefreshing}
                className="p-0.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40"
                aria-label={t(
                  'auto.components.status.bar.StatusBar.3325d996cb',
                  'Refresh rate limits'
                )}
              >
                <RefreshCw
                  size={11}
                  className={isRefreshing || anyFetching ? 'animate-spin' : ''}
                />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6}>
              {t('auto.components.status.bar.StatusBar.c8857b40f7', 'Refresh usage data')}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      {hasVisibleUsageMeters ? (
        // Why: every chip in every form, never shown and never changed by the layout choice.
        <div
          aria-hidden="true"
          inert
          className="pointer-events-none invisible absolute left-0 top-0 flex w-max items-center"
        >
          <span data-measure-unit="" className="inline-flex">
            <UsageUnitLabel display={usagePercentageDisplay} />
          </span>
          {rosterProviders.flatMap((p) =>
            USAGE_ROW_LEVELS.map((level, index) => (
              <span
                key={`${p.provider}-${index}`}
                data-measure-chip={p.provider}
                data-measure-level={index}
                className="inline-flex"
              >
                <ProviderSegment
                  p={p}
                  expiryNow={now}
                  compact={level.compact}
                  display={usagePercentageDisplay}
                  mode={levelMode(index)}
                  barMode={statusBarUsageMode}
                  countdownActive={false}
                  measuring
                />
              </span>
            ))
          )}
          <span data-measure-more="" className="inline-flex">
            <UsageOverflowChip
              hidden={[]}
              providerCount={rosterProviders.length}
              display={usagePercentageDisplay}
            />
          </span>
        </div>
      ) : null}
    </div>
  )
}
