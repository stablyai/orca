import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Activity, BrushCleaning, ListOrdered, Terminal } from 'lucide-react'
import React, { useState } from 'react'
import { HeavyCommandPanel } from '../../../host-workloads/HeavyCommandPanel'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/runtime/hosts/selection/settings-host-scope'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { ResourcePtyPanel, type ResourcePtyEndAllConfirmation } from '../pty/ResourcePtyPanel'
import type { useResourceUsageStatusController } from '../use-resource-usage-status-controller'
import {
  renderDaemonUnreachableBanner,
  renderResourceUsagePopoverHeaderActions,
  renderResourceUsageSummary
} from './resource-usage-popover-summary'
import { renderResourceUsagePopoverBody } from './resource-usage-popover-body'
import { OrphanTerminalsBanner, ResourceUsageCleanupPanel } from './resource-usage-cleanup-panel'
import { HostRecoveryBlock } from './resource-usage-host-notice-row'
import { LocalOnlyGate } from './resource-usage-machine-scope'
import { OpenedMachineBar, ResourceMachines } from '../machines/ResourceMachines'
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
  const ptysLabel = t('resourceManager.ptys', 'PTYs')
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
    openSpaceResults
  } = controller
  const listShown = controller.machineListShown
  const { navigated, showMachine, selectTab } = useMachineNavigation(controller)

  return (
    <Tabs value={controller.selectedTab} onValueChange={selectTab} className="min-h-0 flex-1">
      {/* Why: one child, so the header row sits flush on the content; the tabs are the header, with no separate title bar. */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-10 shrink-0 items-stretch justify-between gap-2 border-b border-border px-3">
          <TabsList
            variant="line"
            size="header"
            aria-label={t('auto.components.status.bar.StatusBar.d1e1a7a6bf', 'Resource Manager')}
          >
            <TabsTrigger value="resources">
              <Activity aria-hidden="true" className="size-3" />
              {t('resourceManager.resources', 'Resources')}
            </TabsTrigger>
            <TabsTrigger value="ptys" className="group/pty-tab after:hidden">
              {/* Reserve 3-digit width without eager reads; a 4th digit borrows existing gap-4 space. */}
              <span aria-hidden="true" className="invisible inline-flex items-center gap-1.5">
                <Terminal className="size-3" />
                {ptysLabel}
                <span className="font-normal tabular-nums">000</span>
              </span>
              <span className="absolute inset-y-0 start-0 inline-flex w-max items-center gap-1.5 after:pointer-events-none after:absolute after:inset-x-0 after:bottom-[-1px] after:h-0.5 after:bg-foreground after:opacity-0 after:transition-opacity group-data-[state=active]/pty-tab:after:opacity-100">
                <Terminal aria-hidden="true" className="size-3" />
                {ptysLabel}
                {!serverEnvironmentId && controller.localPtyInventory.observedAt !== null && (
                  <span className="font-normal text-muted-foreground tabular-nums">
                    {controller.localPtyInventory.sessionInventory.count}
                  </span>
                )}
              </span>
            </TabsTrigger>
            <TabsTrigger value="cleanup">
              <BrushCleaning aria-hidden="true" className="size-3" />
              {t('resourceManager.cleanup.tab', 'Cleanup')}
              {orphanCount > 0 ? (
                <span className="rounded-full bg-status-warning-background px-1.5 py-0.5 text-[10px] leading-none font-semibold text-status-warning-text tabular-nums">
                  {orphanCount}
                </span>
              ) : spaceScanReady ? (
                <span className="size-1.5 rounded-full bg-theme-accent" aria-hidden />
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="commands">
              <ListOrdered aria-hidden="true" className="size-3" />
              {t('heavyCommands.tab', 'Commands')}
            </TabsTrigger>
          </TabsList>
          <div className="flex items-center">
            {controller.selectedTab !== 'commands' &&
              renderResourceUsagePopoverHeaderActions(
                {
                  daemonActions,
                  // Resources moves between machines through its list.
                  beforeMenu: controller.machine.hasOtherMachines &&
                    !(controller.hasMachineList && controller.selectedTab === 'resources') && (
                      <UsageMachineSwitcher machine={controller.machine} iconOnly />
                    ),
                  serverShown: serverEnvironmentId !== null,
                  stale:
                    !listShown &&
                    (controller.selectedTab === 'resources' ||
                      controller.selectedTab === 'cleanup') &&
                    !daemonUnreachable &&
                    sessionsOnlyError,
                  staleSince:
                    controller.resourcesObservedAt === null
                      ? null
                      : new Date(controller.resourcesObservedAt).toLocaleTimeString(intlLocale),
                  onRefresh: listShown
                    ? undefined
                    : serverEnvironmentId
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
          {controller.showsMachineList ? (
            <MachineListView
              controller={controller}
              focusShown={navigated}
              onOpenMachine={() => showMachine(true)}
            />
          ) : (
            <>
              {controller.hasMachineList && (
                <OpenedMachineBar
                  label={controller.machine.shownLabel ?? serverEnvironmentId ?? ''}
                  autoFocus={navigated}
                  onBack={() => showMachine(false)}
                />
              )}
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
            </>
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
        <TabsContent value="commands" className="min-h-0 data-[state=inactive]:hidden">
          <div className="h-full overflow-y-auto scrollbar-sleek">
            {controller.commandViewActive ? (
              <HeavyCommandPanel compact scope={LOCAL_SETTINGS_HOST_SCOPE} />
            ) : null}
          </div>
        </TabsContent>
      </div>
    </Tabs>
  )
}

type Controller = ReturnType<typeof useResourceUsageStatusController>

function useMachineNavigation({
  setMachineOpened,
  setSelectedTab
}: Pick<Controller, 'setMachineOpened' | 'setSelectedTab'>) {
  // Focus follows a move between the list and a machine, but never the popover's opening or a tab change.
  const [navigated, setNavigated] = useState(false)
  return {
    navigated,
    showMachine: (opened: boolean): void => {
      setNavigated(true)
      setMachineOpened(opened)
    },
    selectTab: (tab: string): void => {
      setNavigated(false)
      setSelectedTab(tab)
    }
  }
}

function MachineListView({
  controller,
  focusShown,
  onOpenMachine
}: {
  controller: Controller
  focusShown: boolean
  onOpenMachine: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { daemonActions, daemonUnreachable, machine } = controller
  return (
    <>
      {daemonUnreachable && renderDaemonUnreachableBanner({ daemonActions }, t)}
      <ResourceMachines
        active={controller.resourceViewActive}
        shownHostId={machine.shownHostId}
        followedHostId={controller.followedMachineHostId}
        followedLabel={machine.followLabel}
        focusShown={focusShown}
        onOpenMachine={onOpenMachine}
      />
    </>
  )
}
