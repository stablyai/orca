import React, { useId, useRef } from 'react'
import { RefreshCw } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  preloadUsageRosterMenuPanel,
  UsageRosterMenuContent
} from './usage/UsageRosterMenuContent'
import { StatusBarUsageEmptyCta } from './usage/StatusBarUsageEmptyCta'
import { StatusBarUsageChangeNotices } from './usage/StatusBarUsageChangeNotices'
import {
  ClippedRowProviderSegment,
  ProviderSegment,
  isUsageUrgent
} from './usage/StatusBarProviderSegment'
import { UsageOverflowChip } from './usage/usage-overflow-chip'
import { getUsageChipDescription } from './usage/UsageErrorAlert'
import {
  USAGE_ROW_LEVELS,
  chooseUsageRowLayout,
  type UsageChipFacts,
  type UsageRowLayout
} from './composition/status-bar-usage-collapse'
import { useUsageRowWidths } from './composition/use-usage-row-widths'
import { UsageUnitLabel, usageChipShowsPercentage } from './usage/usage-unit-label'
import type { useStatusBarController } from './composition/use-status-bar-controller'

type StatusBarController = NonNullable<ReturnType<typeof useStatusBarController>>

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
    rosterProviders,
    showEmptyUsageCta,
    statusBarUsageMode,
    usageSurface,
    usageMenuFocusHandoff,
    usageMenuOpen,
    usagePercentageDisplay
  } = controller
  const levelMode = (level: number) =>
    USAGE_ROW_LEVELS[level]?.tightestOnly ? 'compact' : statusBarUsageMode
  const chipFacts: UsageChipFacts[] = rosterProviders.map((p) => ({
    provider: p.provider,
    urgent: isUsageUrgent(p),
    percentage: [
      usageChipShowsPercentage(p, levelMode(0), t),
      usageChipShowsPercentage(p, levelMode(1), t),
      usageChipShowsPercentage(p, levelMode(2), t)
    ]
  }))
  const usageLayout: UsageRowLayout = usageWidths
    ? chooseUsageRowLayout(usageWidths, chipFacts)
    : { level: 0, collapsed: [] }
  const usageMode = levelMode(usageLayout.level)
  const usageCompact = USAGE_ROW_LEVELS[usageLayout.level]?.compact ?? false
  const shownProviders = rosterProviders.filter((p) => !usageLayout.collapsed.includes(p.provider))
  const hiddenProviders = rosterProviders.filter((p) => usageLayout.collapsed.includes(p.provider))
  const showUnitLabel = shownProviders.some((p) => usageChipShowsPercentage(p, usageMode, t))
  // Why: chips show errors as bare alerts, so the menu button carries their messages for keyboard users.
  const alertDescriptionId = useId()
  const alertDescription = rosterProviders
    .map((p) => getUsageChipDescription(p, t))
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
                  onPointerEnter={preloadUsageRosterMenuPanel}
                  onFocus={preloadUsageRosterMenuPanel}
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
                      compact={usageCompact}
                      display={usagePercentageDisplay}
                      mode={usageMode}
                      barMode={statusBarUsageMode}
                      hostLabel={remoteOwner?.label}
                    />
                  ))}
                  {hiddenProviders.length > 0 ? (
                    <UsageOverflowChip
                      hidden={hiddenProviders}
                      providerCount={rosterProviders.length}
                      display={usagePercentageDisplay}
                      hostLabel={remoteOwner?.label}
                    />
                  ) : null}
                </button>
              </DropdownMenuTrigger>
              <UsageRosterMenuContent
                controller={controller}
                side="top"
                align="start"
                // Reserve footer height so the popover and drill-in submenus stay above the status bar.
                collisionPadding={{ top: 8, bottom: 32, left: 8, right: 8 }}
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
              />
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
