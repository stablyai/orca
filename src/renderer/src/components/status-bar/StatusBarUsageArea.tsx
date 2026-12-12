import React, { useId, useState } from 'react'
import { BarChart3, RefreshCw } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { UsageRosterPanel } from './usage/UsageRosterPanel'
import { AllHostsUsagePanel, type RenderHostUsageRow } from './usage/AllHostsUsagePanel'
import { UsagePopoverHeader, type UsageHostView } from './usage/UsagePopoverHeader'
import { UsagePopoverFooter } from './usage/UsagePopoverFooter'
import { useAppStore } from '../../store'
import { isWebClientLocation } from '../../app-shell/platform/web-client-location'
import { isRuntimeHostContactRevoked } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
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

type StatusBarController = NonNullable<ReturnType<typeof useStatusBarController>>

/** The status bar's usage chips, their roster popover and the refresh button. */
export function StatusBarUsageArea({
  controller
}: {
  controller: StatusBarController
}): React.JSX.Element {
  const t = useTranslate()
  const [hostView, setHostView] = useState<UsageHostView>('focused')
  const webClient = isWebClientLocation()
  const hasPairedHosts = useAppStore(
    (state) =>
      !webClient &&
      state.runtimeEnvironments.some(
        (environment) =>
          !isRuntimeHostContactRevoked(state.runtimeStatusByEnvironmentId?.get(environment.id))
      )
  )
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
    setStatusBarUsageMode,
    showEmptyUsageCta,
    statusBarUsageMode,
    usageMachine,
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
  // Claude, Codex and Antigravity details also expose account switching and runtime controls.
  const renderRosterRow: RenderHostUsageRow = (p, rowNode, usage, renderRowWithAction) => {
    if (p.provider === 'claude') {
      return (
        <ClaudeSwitcherMenu
          claude={p}
          ownerUsage={usage}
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
          ownerUsage={usage}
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
          ownerUsage={usage}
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
  }
  // Why: only paired hosts give the popover more than one machine to show.
  const allHosts = hasPairedHosts && hostView === 'all'
  // Why the setting, not usageMode: the measured gap and label must not depend on the layout choice.
  const compactBar = statusBarUsageMode === 'compact'

  // Why: usage gives way first, but keeps enough width to stay clickable; its popover holds
  // every provider. Its form is chosen from widths measured off-layout (see useUsageRowWidths).
  return (
    <div
      ref={usageAreaRef}
      data-usage-area=""
      className={cn(
        'relative flex flex-1 items-center overflow-clip [overflow-clip-margin:3px] text-[11px]',
        hasVisibleUsageMeters || hasPairedHosts ? 'min-w-16' : 'min-w-0'
      )}
    >
      <div data-usage-row="" className="flex shrink-0 items-center gap-3">
        {isEmptyUsageState && !hasPairedHosts ? (
          showEmptyUsageCta ? (
            <StatusBarUsageEmptyCta remoteOwner={remoteOwner} />
          ) : null
        ) : usageSurface === 'menu' || hasPairedHosts ? (
          <StatusBarUsageChangeNotices hasVisibleUsageMeters={hasVisibleUsageMeters}>
            <DropdownMenu
              open={usageMenuOpen}
              onOpenChange={handleUsageMenuOpenChange}
              modal={false}
            >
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
                  {!hasVisibleUsageMeters ? (
                    <>
                      <BarChart3 className="size-3.5" />
                      {t('auto.components.status.bar.UsageRosterPanel.title', 'Usage')}
                    </>
                  ) : null}
                  {showUnitLabel ? <UsageUnitLabel display={usagePercentageDisplay} /> : null}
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
                {allHosts ? (
                  <AllHostsUsagePanel
                    onHostViewChange={setHostView}
                    display={usagePercentageDisplay}
                    statusBarUsageMode={statusBarUsageMode}
                    onStatusBarUsageModeChange={setStatusBarUsageMode}
                    renderRow={renderRosterRow}
                    actionsAvailable={
                      remoteOwner === null ||
                      remoteOwner.environmentId !== null ||
                      remoteOwner.wslDistro !== undefined
                    }
                    onUsageDetails={handleUsageDetails}
                    onManageAccounts={handleManageAccounts}
                  />
                ) : isEmptyUsageState ? (
                  <>
                    <UsagePopoverHeader
                      hostView={hasPairedHosts ? hostView : undefined}
                      onHostViewChange={setHostView}
                      machine={usageMachine}
                      statusBarUsageMode={statusBarUsageMode}
                      onStatusBarUsageModeChange={setStatusBarUsageMode}
                      isRefreshing={isRefreshing || anyFetching}
                      onRefresh={handleRefresh}
                    />
                    <div className="border-t border-border/70 px-3.5 py-2.5">
                      <StatusBarUsageEmptyCta
                        remoteOwner={remoteOwner}
                        onBeforeOpen={() => handleUsageMenuOpenChange(false)}
                      />
                    </div>
                    <UsagePopoverFooter
                      actionsAvailable={
                        remoteOwner === null ||
                        remoteOwner.environmentId !== null ||
                        remoteOwner.wslDistro !== undefined
                      }
                      onUsageDetails={handleUsageDetails}
                      onManageAccounts={handleManageAccounts}
                    />
                  </>
                ) : (
                  <UsageRosterPanel
                    hostView={hasPairedHosts ? hostView : undefined}
                    onHostViewChange={setHostView}
                    // Why: a WSL distro's accounts are managed on this device, so its rows stay actionable.
                    actionsAvailable={
                      remoteOwner === null ||
                      remoteOwner.environmentId !== null ||
                      remoteOwner.wslDistro !== undefined
                    }
                    providers={rosterProviders}
                    display={usagePercentageDisplay}
                    machine={usageMachine}
                    statusBarUsageMode={statusBarUsageMode}
                    onStatusBarUsageModeChange={setStatusBarUsageMode}
                    isRefreshing={isRefreshing || anyFetching}
                    onRefresh={handleRefresh}
                    isProviderRefreshing={isProviderRefreshing}
                    onRefreshProvider={(provider) => void handleRefreshProvider(provider)}
                    onOpenProvider={handleOpenProviderAccounts}
                    onSignIn={handleOpenProviderAccounts}
                    canSignIn={canSignInFromUsageRow}
                    onManageAccounts={handleManageAccounts}
                    onUsageDetails={handleUsageDetails}
                    renderRow={(p, rowNode, renderRowWithAction) =>
                      // Why: a placeholder has nothing to drill into; its row opens the host's accounts.
                      isOwnerNotSetUpPlaceholder(p)
                        ? null
                        : renderRosterRow(p, rowNode, ownerUsage, renderRowWithAction)
                    }
                  />
                )}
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
