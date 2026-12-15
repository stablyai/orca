import React, { useEffect, useId } from 'react'
import { RefreshCw } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { UsageRosterPanel } from './usage/UsageRosterPanel'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from './composition/status-bar-context-menu-policy'
import { StatusBarUsageEmptyCta } from './usage/StatusBarUsageEmptyCta'
import { StatusBarUsageChangeNotices } from './usage/StatusBarUsageChangeNotices'
import { ClaudeSwitcherMenu } from './accounts/ClaudeSwitcherMenu'
import { CodexSwitcherMenu } from './accounts/CodexSwitcherMenu'
import { AntigravitySwitcherMenu } from './accounts/AntigravitySwitcherMenu'
import { isUsageDialogTarget, ProviderDetailsMenu } from './usage/ProviderDetailsMenu'
import { isUsageOptionsMenuTarget } from './usage/UsageOptionsMenu'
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
import { isOwnerNotSetUpPlaceholder } from './usage/owner-usage-rate-limits'
import { appStoreActions } from '@/store/actions'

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
    canSignInFromUsageRow,
    handleManageAccounts,
    handleOpenProviderAccounts,
    handleRefresh,
    handleRefreshProvider,
    handleUsageDetails,
    handleUsageMenuOpenChange,
    hasVisibleUsageMeters,
    isEmptyUsageState,
    isProviderRefreshing,
    isRefreshing,
    ownerUsage,
    remoteOwner,
    rosterProviders,
    showEmptyUsageCta,
    claudeAccounts,
    statusBarUsageMode,
    usageMachine,
    usageSurface,
    usageMenuFocusHandoff,
    usageMenuOpen,
    usagePercentageDisplay
  } = controller
  const { shown: shownClaudeAccountMeters, usageChips } = claudeAccounts
  const levelMode = (level: number) =>
    USAGE_ROW_LEVELS[level]?.tightestOnly ? 'compact' : statusBarUsageMode
  const chipFacts: UsageChipFacts[] = usageChips.map(({ key, p }) => ({
    provider: key,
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
  const shownChips = usageChips.filter((chip) => !usageLayout.collapsed.includes(chip.key))
  const hiddenChips = usageChips.filter((chip) => usageLayout.collapsed.includes(chip.key))
  const showUnitLabel = shownChips.some(({ p }) => usageChipShowsPercentage(p, usageMode, t))
  // Why: chips show errors as bare alerts, so the menu button carries their messages for keyboard users.
  const alertDescriptionId = useId()
  const alertDescription = usageChips
    .map(({ p }) => getUsageChipDescription(p, t))
    .filter(Boolean)
    .join('. ')
  // Why the setting, not usageMode: the measured gap and label must not depend on the layout choice.
  const compactBar = statusBarUsageMode === 'compact'
  const remoteOwned = remoteOwner !== null
  const shownAccountIds = shownClaudeAccountMeters.map((meter) => meter.accountId).join(',')
  // Why local only: a remote owner's own refresh already re-reads its saved accounts.
  const fetchAccountReadings = (force: boolean): void => {
    if (shownAccountIds && !remoteOwned) {
      void appStoreActions.fetchInactiveClaudeAccountUsage(false, force)
    }
  }
  useEffect(() => {
    // Why once per shown set: readings live only in memory, and the main process debounces repeats.
    if (shownAccountIds && !remoteOwned) {
      void appStoreActions.fetchInactiveClaudeAccountUsage()
    }
  }, [shownAccountIds, remoteOwned])
  const handleUsageOpenChange = (open: boolean): void => {
    if (open) {
      fetchAccountReadings(false)
    }
    handleUsageMenuOpenChange(open)
  }
  const handleRefreshAll = (): Promise<void> => {
    fetchAccountReadings(true)
    return handleRefresh()
  }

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
            <DropdownMenu open={usageMenuOpen} onOpenChange={handleUsageOpenChange} modal={false}>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  data-usage-trigger=""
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
                  {usageChips.length === 0 ? (
                    <span className="text-muted-foreground">
                      {t('auto.components.status.bar.UsageRosterPanel.title', 'Usage')}
                    </span>
                  ) : null}
                  {shownChips.map(({ key, p, account }) => {
                    const segment = (
                      <ClippedRowProviderSegment
                        p={p}
                        compact={usageCompact}
                        display={usagePercentageDisplay}
                        mode={usageMode}
                        barMode={statusBarUsageMode}
                        hostLabel={remoteOwner?.label}
                        accountLabel={account?.label}
                      />
                    )
                    // Why opacity only: a fade cannot change the widths the row layout was measured at.
                    return account ? (
                      <span
                        key={key}
                        className="inline-flex animate-in fade-in-0 duration-200 motion-reduce:animate-none"
                      >
                        {segment}
                      </span>
                    ) : (
                      <React.Fragment key={key}>{segment}</React.Fragment>
                    )
                  })}
                  {hiddenChips.length > 0 ? (
                    <UsageOverflowChip
                      hidden={hiddenChips}
                      providerCount={usageChips.length}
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
                onCloseAutoFocus={usageMenuFocusHandoff.onCloseAutoFocus}
              >
                <UsageRosterPanel
                  // Why: a WSL distro's accounts are managed on this device, so its rows stay actionable.
                  actionsAvailable={
                    remoteOwner === null ||
                    remoteOwner.environmentId !== null ||
                    remoteOwner.wslDistro !== undefined
                  }
                  providers={rosterProviders}
                  claudeAccounts={shownClaudeAccountMeters}
                  display={usagePercentageDisplay}
                  machine={usageMachine}
                  statusBarUsageMode={statusBarUsageMode}
                  isRefreshing={isRefreshing || anyFetching}
                  onRefresh={handleRefreshAll}
                  isProviderRefreshing={isProviderRefreshing}
                  onRefreshProvider={(provider) => void handleRefreshProvider(provider)}
                  onOpenProvider={handleOpenProviderAccounts}
                  onSignIn={handleOpenProviderAccounts}
                  canSignIn={canSignInFromUsageRow}
                  onManageAccounts={handleManageAccounts}
                  onUsageDetails={handleUsageDetails}
                  renderRow={(p, rowNode, renderRowWithAction) => {
                    // Why: a placeholder has nothing to drill into; its row opens the host's accounts.
                    if (isOwnerNotSetUpPlaceholder(p)) {
                      return null
                    }
                    // Claude/Codex detail panels also expose account switching and runtime controls.
                    if (p.provider === 'claude') {
                      return (
                        <ClaudeSwitcherMenu
                          claude={p}
                          ownerUsage={ownerUsage}
                          asSubmenu
                          triggerContent={rowNode}
                          renderTriggerContent={renderRowWithAction}
                        />
                      )
                    }
                    if (p.provider === 'codex') {
                      return (
                        <CodexSwitcherMenu
                          codex={p}
                          ownerUsage={ownerUsage}
                          asSubmenu
                          triggerContent={rowNode}
                          renderTriggerContent={renderRowWithAction}
                        />
                      )
                    }
                    if (p.provider === 'antigravity') {
                      return (
                        <AntigravitySwitcherMenu
                          antigravity={p}
                          ownerUsage={ownerUsage}
                          asSubmenu
                          triggerContent={rowNode}
                        />
                      )
                    }
                    return (
                      <ProviderDetailsMenu
                        provider={p}
                        asSubmenu
                        triggerContent={rowNode}
                        ariaLabel={t(
                          'auto.components.status.bar.UsageRosterPanel.openDetails',
                          'Open usage details'
                        )}
                      />
                    )
                  }}
                />
              </DropdownMenuContent>
            </DropdownMenu>
          </StatusBarUsageChangeNotices>
        ) : null}
        {anyVisible && !isEmptyUsageState && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                data-usage-refresh=""
                onClick={handleRefreshAll}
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
          {usageChips.flatMap(({ key, p }) =>
            USAGE_ROW_LEVELS.map((level, index) => (
              <span
                key={`${key}-${index}`}
                data-measure-chip={key}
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
              providerCount={usageChips.length}
              display={usagePercentageDisplay}
            />
          </span>
        </div>
      ) : null}
    </div>
  )
}
