import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { AllHostsUsagePanel } from './AllHostsUsagePanel'
import type { RenderHostUsageRow } from './HostUsageSection'
import type { UsageHostView } from './UsagePopoverHeader'
import { StatusBarUsageEmptyCta } from './StatusBarUsageEmptyCta'
import { UsageRosterPanel } from './UsageRosterPanel'
import { ClaudeSwitcherMenu } from '../accounts/ClaudeSwitcherMenu'
import { CodexSwitcherMenu } from '../accounts/CodexSwitcherMenu'
import { AntigravitySwitcherMenu } from '../accounts/AntigravitySwitcherMenu'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'
import { isOwnerNotSetUpPlaceholder } from './owner-usage-rate-limits'
import type { UsageRosterLoading } from './use-usage-roster-switch'
import type { useStatusBarController } from '../composition/use-status-bar-controller'

type StatusBarController = NonNullable<ReturnType<typeof useStatusBarController>>

/** The usage menu's roster and per-provider drill-ins; split out because the menu starts closed. */
export function StatusBarUsageMenuPanel({
  controller,
  loading,
  hostView,
  onHostViewChange
}: {
  controller: StatusBarController
  loading: UsageRosterLoading
  hostView?: UsageHostView
  onHostViewChange: (view: UsageHostView) => void
}): React.JSX.Element {
  const t = useTranslate()
  const {
    answeredUsageProviders,
    anyFetching,
    canSignInFromUsageRow,
    handleManageAccounts,
    handleOpenProviderAccounts,
    handleRefresh,
    handleRefreshProvider,
    handleUsageDetails,
    handleUsageMenuOpenChange,
    isProviderRefreshing,
    isRefreshing,
    ownerUsage,
    remoteOwner,
    showEmptyUsageCta,
    statusBarUsageMode,
    usageMachine,
    usagePercentageDisplay
  } = controller
  // Claude, Codex and Antigravity details also expose account switching and runtime controls.
  const renderRosterRow: RenderHostUsageRow = (p, rowNode, usage, renderRowWithAction) => {
    if (p.provider === 'claude') {
      return <ClaudeSwitcherMenu claude={p} ownerUsage={usage} asSubmenu triggerContent={rowNode} />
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
  return (
    <UsageRosterPanel
      hostView={hostView}
      onHostViewChange={onHostViewChange}
      actionsAvailable={actionsAvailable}
      providers={answeredUsageProviders}
      loading={loading}
      emptyAction={
        hostView && showEmptyUsageCta ? (
          <StatusBarUsageEmptyCta
            remoteOwner={remoteOwner}
            onBeforeOpen={() => handleUsageMenuOpenChange(false)}
          />
        ) : null
      }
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
