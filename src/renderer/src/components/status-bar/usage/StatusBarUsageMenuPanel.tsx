import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { KimiMenu } from './KimiBalanceView'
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
  loading
}: {
  controller: StatusBarController
  loading: UsageRosterLoading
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
    isProviderRefreshing,
    isRefreshing,
    kimiBalance,
    ownerUsage,
    remoteOwner,
    statusBarUsageMode,
    usageMachine,
    usagePercentageDisplay
  } = controller
  return (
    <UsageRosterPanel
      localBalance={
        kimiBalance && (
          <KimiMenu
            balance={kimiBalance}
            manual={controller.kimiRefresh}
            mode={statusBarUsageMode}
            display={usagePercentageDisplay}
          />
        )
      }
      // Why: a WSL distro's accounts are managed on this device, so its rows stay actionable.
      actionsAvailable={
        remoteOwner === null ||
        remoteOwner.environmentId !== null ||
        remoteOwner.wslDistro !== undefined
      }
      providers={answeredUsageProviders}
      loading={loading}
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
  )
}
