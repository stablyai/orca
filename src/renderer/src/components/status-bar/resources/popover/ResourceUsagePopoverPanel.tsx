import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Activity, Sparkles, Terminal } from 'lucide-react'
import React from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { ResourcePtyPanel, type ResourcePtyEndAllConfirmation } from '../pty/ResourcePtyPanel'
import type { useResourceUsageStatusController } from '../use-resource-usage-status-controller'
import {
  renderDaemonUnreachableBanner,
  renderResourceUsagePopoverHeaderActions,
  renderResourceUsageSummary
} from './resource-usage-popover-summary'
import { renderResourceUsagePopoverBody } from './resource-usage-popover-body'
import { ResourceRamWarningRow } from './resource-ram-warning-row'
import { OrphanTerminalsBanner, ResourceUsageCleanupPanel } from './resource-usage-cleanup-panel'
import { HostRecoveryBlock } from './resource-usage-host-notice-row'
import { LocalOnlyGate } from './resource-usage-machine-scope'
import { UsageMachineSwitcher } from '../../usage/UsageMachineSwitcher'

export { ResourceUsageDialogs } from './ResourceUsageDialogs'

/** The Resource Manager popover's tabs, loaded on first hover, focus or open of the status-bar trigger. */
export function ResourceUsagePopoverPanel({
  controller,
  onConfirmEndAll
}: {
  controller: ReturnType<typeof useResourceUsageStatusController>
  onConfirmEndAll: (confirmation: ResourcePtyEndAllConfirmation) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const {
    setOpen,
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
    spaceScanReady,
    unifiedRepos,
    teammateRows,
    orphanCount,
    memoryMetricCopy,
    ownerSplit,
    commitToneClass,
    commitBadgeLabel,
    daemonUnreachable,
    sessionsOnlyError,
    toggleRepo,
    toggleWorktree,
    navigateToWorktree,
    navigateToTab,
    openChat,
    sharedAgentUsage,
    deleteWorktree,
    handleOpenWorkspaceCleanup,
    handleKillSession,
    handleKillOrphans,
    endingOrphans,
    openSpaceResults,
    terminalMemoryLabel,
    ramOverWarning,
    ramWarningMb
  } = controller

  return (
    <Tabs
      value={controller.selectedTab}
      onValueChange={controller.setSelectedTab}
      className="min-h-0 flex-1"
    >
      {/* Why: one child, so the header row sits flush on the content; the tabs are the header, with no separate title bar. */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-10 shrink-0 items-stretch justify-between gap-2 border-b border-border px-3">
          <TabsList variant="line" size="header">
            <TabsTrigger value="resources">
              <Activity aria-hidden="true" className="size-3" />
              {t('resourceManager.resources', 'Resources')}
            </TabsTrigger>
            <TabsTrigger value="ptys">
              <Terminal aria-hidden="true" className="size-3" />
              {t('resourceManager.ptys', 'PTYs')}
              {!serverEnvironmentId && controller.localPtyInventory.observedAt !== null && (
                <span className="font-normal text-muted-foreground tabular-nums">
                  {controller.localPtyInventory.sessionInventory.count}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="cleanup">
              <Sparkles aria-hidden="true" className="size-3" />
              {t('resourceManager.cleanup.tab', 'Cleanup')}
              {orphanCount > 0 ? (
                <span className="rounded-full bg-status-warning-background px-1.5 py-0.5 text-[10px] leading-none font-semibold text-status-warning-text tabular-nums">
                  {orphanCount}
                </span>
              ) : spaceScanReady ? (
                <span className="size-1.5 rounded-full bg-theme-accent" aria-hidden />
              ) : null}
            </TabsTrigger>
          </TabsList>
          <div className="flex items-center">
            {renderResourceUsagePopoverHeaderActions(
              {
                daemonActions,
                beforeMenu: controller.machine.hasOtherMachines && (
                  <UsageMachineSwitcher machine={controller.machine} iconOnly />
                ),
                serverShown: serverEnvironmentId !== null,
                stale:
                  (controller.selectedTab === 'resources' ||
                    controller.selectedTab === 'cleanup') &&
                  !daemonUnreachable &&
                  sessionsOnlyError,
                staleSince:
                  controller.resourcesObservedAt === null
                    ? null
                    : new Date(controller.resourcesObservedAt).toLocaleTimeString(intlLocale),
                onRefresh: serverEnvironmentId
                  ? controller.selectedTab === 'resources'
                    ? controller.refreshResources
                    : undefined
                  : controller.selectedTab === 'ptys'
                    ? () => void controller.localPtyInventory.refreshSessions()
                    : controller.selectedTab === 'cleanup'
                      ? controller.refreshCleanupSessions
                      : controller.refreshResources
              },
              t
            )}
          </div>
        </div>
        <TabsContent
          value="resources"
          className="flex min-h-0 flex-col data-[state=inactive]:hidden"
        >
          {controller.actionError && (
            <p role="alert" className="px-3 py-2 text-xs text-destructive">
              {controller.actionError}
            </p>
          )}
          {daemonUnreachable && renderDaemonUnreachableBanner({ daemonActions }, t)}
          {(ownerSplit || serverProblem) && (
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
          <ResourceRamWarningRow
            terminalMemoryLabel={terminalMemoryLabel}
            ramOverWarning={ramOverWarning}
            ramWarningMb={ramWarningMb}
            t={t}
          />
          <OrphanTerminalsBanner
            orphanCount={orphanCount}
            endingOrphans={endingOrphans}
            onEndOrphans={handleKillOrphans}
            onOpenCleanup={() => controller.setSelectedTab('cleanup')}
            t={t}
          />
          {renderResourceUsagePopoverBody(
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
              hostRecovery:
                serverEnvironmentId && serverProblem ? (
                  <HostRecoveryBlock
                    problem={serverProblem}
                    environmentId={serverEnvironmentId}
                    hostLabel={controller.machine.shownLabel ?? serverEnvironmentId}
                    onLeave={() => setOpen(false)}
                    onReconnected={controller.refreshResources}
                  />
                ) : null
            },
            t
          )}
        </TabsContent>
        <TabsContent value="ptys" className="min-h-0 data-[state=inactive]:hidden">
          <LocalOnlyGate tab="ptys" controller={controller}>
            <ResourcePtyPanel
              active={controller.ptyViewActive}
              inventory={controller.localPtyInventory}
              actions={controller.ptyActions}
              bindings={controller.ptySessionBindings}
              worktrees={controller.allWorktrees}
              repos={controller.repos}
              projectGroups={controller.projectGroups}
              runtimePaneTitlesByTabId={controller.runtimePaneTitlesByTabId}
              liveTabs={controller.resourceSessionBindings.tabsByWorktree}
              activityStamps={controller.ptyActivityStamps}
              onNavigate={navigateToTab}
              onConfirmEndAll={onConfirmEndAll}
            />
          </LocalOnlyGate>
        </TabsContent>
        <TabsContent value="cleanup" className="flex min-h-0 flex-col data-[state=inactive]:hidden">
          <LocalOnlyGate tab="cleanup" controller={controller}>
            <ResourceUsageCleanupPanel
              orphanCount={orphanCount}
              endingOrphans={endingOrphans}
              actionError={controller.actionError}
              onEndOrphans={handleKillOrphans}
              onOpenWorkspaceCleanup={handleOpenWorkspaceCleanup}
              onOpenSpaceResults={openSpaceResults}
              t={t}
            />
          </LocalOnlyGate>
        </TabsContent>
      </div>
    </Tabs>
  )
}
