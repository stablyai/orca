import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { AllHostsUsagePanel } from './AllHostsUsagePanel'
import type { RenderHostUsageRow } from './HostUsageSection'
import { UsagePopoverHeader, type UsageHostView } from './UsagePopoverHeader'
import { UsagePopoverFooter } from './UsagePopoverFooter'
import { StatusBarUsageEmptyCta } from './StatusBarUsageEmptyCta'
import { UsageRosterPanel } from './UsageRosterPanel'
import { ClaudeSwitcherMenu } from '../accounts/ClaudeSwitcherMenu'
import { CodexSwitcherMenu } from '../accounts/CodexSwitcherMenu'
import { AntigravitySwitcherMenu } from '../accounts/AntigravitySwitcherMenu'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'
import { isOwnerNotSetUpPlaceholder } from './owner-usage-rate-limits'
import type { useStatusBarController } from '../composition/use-status-bar-controller'

type StatusBarController = NonNullable<ReturnType<typeof useStatusBarController>>

/** The usage menu's roster and per-provider drill-ins; split out because the menu starts closed. */
export function StatusBarUsageMenuPanel({
  controller,
  hostView,
  onHostViewChange
}: {
  controller: StatusBarController
  hostView?: UsageHostView
  onHostViewChange: (view: UsageHostView) => void
}): React.JSX.Element {
  const t = useTranslate()
  const {
    anyFetching,
    canSignInFromUsageRow,
    handleManageAccounts,
    handleOpenProviderAccounts,
    handleRefresh,
    handleRefreshProvider,
    handleUsageDetails,
    handleUsageMenuOpenChange,
    isEmptyUsageState,
    isProviderRefreshing,
    isRefreshing,
    ownerUsage,
    remoteOwner,
    rosterProviders,
    showEmptyUsageCta,
    statusBarUsageMode,
    usageMachine,
    usagePercentageDisplay
  } = controller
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
  // A WSL distro's accounts are managed on this device, so its rows stay actionable.
  const actionsAvailable =
    remoteOwner === null ||
    remoteOwner.environmentId !== null ||
    remoteOwner.wslDistro !== undefined
  if (hostView === 'all') {
    return (
      <AllHostsUsagePanel
        onHostViewChange={onHostViewChange}
        display={usagePercentageDisplay}
        statusBarUsageMode={statusBarUsageMode}
        renderRow={renderRosterRow}
        actionsAvailable={actionsAvailable}
        onUsageDetails={handleUsageDetails}
        onManageAccounts={handleManageAccounts}
      />
    )
  }
  if (isEmptyUsageState) {
    return (
      <>
        <UsagePopoverHeader
          hostView={hostView}
          onHostViewChange={onHostViewChange}
          machine={usageMachine}
          isRefreshing={isRefreshing || anyFetching}
          onRefresh={handleRefresh}
        />
        {showEmptyUsageCta ? (
          <div className="border-t border-border/70 px-3.5 py-2.5">
            <StatusBarUsageEmptyCta
              remoteOwner={remoteOwner}
              onBeforeOpen={() => handleUsageMenuOpenChange(false)}
            />
          </div>
        ) : null}
        <UsagePopoverFooter
          actionsAvailable={actionsAvailable}
          onUsageDetails={handleUsageDetails}
          onManageAccounts={handleManageAccounts}
        />
      </>
    )
  }
  return (
    <UsageRosterPanel
      hostView={hostView}
      onHostViewChange={onHostViewChange}
      actionsAvailable={actionsAvailable}
      providers={rosterProviders}
      display={usagePercentageDisplay}
      machine={usageMachine}
      statusBarUsageMode={statusBarUsageMode}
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
        // A placeholder opens the host's accounts directly.
        isOwnerNotSetUpPlaceholder(p)
          ? null
          : renderRosterRow(p, rowNode, ownerUsage, renderRowWithAction)
      }
    />
  )
}
