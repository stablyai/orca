import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { useResourceUsageStatusController } from './use-resource-usage-status-controller'
import {
  renderDaemonUnreachableBanner,
  renderResourceUsageSummary
} from './popover/resource-usage-popover-summary'
import { renderResourceUsagePopoverBody } from './popover/resource-usage-popover-body'
import { OrphanTerminalsBanner } from './popover/resource-usage-cleanup-panel'
import { HostRecoveryBlock } from './popover/resource-usage-host-notice-row'
import { ResourceAppLeakHint } from './popover/resource-usage-app-leak-hint'
import { useResourceFleetPick } from './fleet/use-resource-fleet-pick'
import { ResourceFleetOverview } from './fleet/ResourceFleetOverview'
import { ResourceFleetPickBody } from './fleet/ResourceFleetPickBody'

/** The Resources tab: the shown machine's summary and workspaces, or a picked fleet worker's. */
export function ResourceUsageResourcesTab({
  controller,
  onLeave
}: {
  controller: ReturnType<typeof useResourceUsageStatusController>
  onLeave: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const {
    sortOption,
    setSortOption,
    collapsedRepos,
    collapsedWorktrees,
    appCollapsed,
    setAppCollapsed,
    activeWorktreeId,
    setPopoverBodyNode,
    daemonActions,
    resourceSnapshot,
    memoryUnavailable,
    serverEnvironmentId,
    serverProblem,
    unifiedRepos,
    teammateRows,
    orphanCount,
    memoryMetricCopy,
    ownerSplit,
    commitToneClass,
    commitBadgeLabel,
    daemonUnreachable,
    toggleRepo,
    toggleWorktree,
    navigateToWorktree,
    navigateToTab,
    openChat,
    sharedAgentUsage,
    deleteWorktree,
    handleKillSession,
    handleKillOrphans,
    endingOrphans
  } = controller
  const { shownHostId, shownLabel } = controller.machine
  const fleetPick = useResourceFleetPick(controller.open, shownHostId)
  const fleetPicked = fleetPick.pick !== null
  return (
    <>
      {controller.actionError && (
        <p role="alert" className="px-3 py-2 text-xs text-destructive">
          {controller.actionError}
        </p>
      )}
      {daemonUnreachable && renderDaemonUnreachableBanner({ daemonActions }, t)}
      {shownHostId && (
        <ResourceFleetOverview
          shownHostId={shownHostId}
          shownLabel={shownLabel ?? shownHostId}
          view={fleetPick}
        />
      )}
      {!fleetPicked && (ownerSplit || serverProblem) && (
        <div className="min-h-0 max-h-[40%] overflow-y-auto scrollbar-sleek">
          {renderResourceUsageSummary(
            {
              ownerSplit,
              hostTotalMemory: resourceSnapshot?.host.totalMemory,
              commitBadgeLabel,
              commitToneClass,
              agentsUnknown: controller.agentsUnknown,
              unknownReason: controller.serverUnknownReason
            },
            t
          )}
        </div>
      )}
      <OrphanTerminalsBanner
        orphanCount={orphanCount}
        endingOrphans={endingOrphans}
        onEndOrphans={handleKillOrphans}
        onOpenCleanup={() => controller.setSelectedTab('cleanup')}
        t={t}
      />
      {fleetPicked ? (
        <ResourceFleetPickBody
          view={fleetPick}
          tree={{
            sortOption,
            collapsedRepos,
            toggleRepo,
            collapsedWorktrees,
            activeWorktreeId,
            toggleWorktree,
            navigateToWorktree,
            navigateToTab,
            onDelete: deleteWorktree,
            onKillSession: handleKillSession,
            onOpenChat: openChat
          }}
        />
      ) : (
        renderResourceUsagePopoverBody(
          {
            setPopoverBodyNode,
            unifiedRepos,
            teammateRows,
            resourceSnapshot,
            memoryUnavailable,
            sortOption,
            setSortOption,
            memoryMetricCopy,
            collapsedRepos,
            toggleRepo,
            collapsedWorktrees,
            activeWorktreeId,
            toggleWorktree,
            navigateToWorktree,
            navigateToTab,
            openChat,
            sharedAgentUsage,
            deleteWorktree,
            handleKillSession,
            appCollapsed,
            setAppCollapsed,
            daemonUnreachable,
            appNote: !serverEnvironmentId && resourceSnapshot && (
              <ResourceAppLeakHint
                appMemory={resourceSnapshot.app.memory}
                localAgentMemory={ownerSplit?.agents.memory ?? 0}
              />
            ),
            hostRecovery:
              serverEnvironmentId && serverProblem ? (
                <HostRecoveryBlock
                  problem={serverProblem}
                  environmentId={serverEnvironmentId}
                  hostLabel={controller.machine.shownLabel ?? serverEnvironmentId}
                  onLeave={onLeave}
                  onReconnected={controller.refreshResources}
                />
              ) : null
          },
          t
        )
      )}
    </>
  )
}
