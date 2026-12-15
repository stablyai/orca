import { HeavyCommandPanel } from '../../host-workloads/HeavyCommandPanel'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../../settings/host-scope/settings-host-scope'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Activity, ListOrdered, Sparkles, Terminal } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { ResourcePtyPanel, type ResourcePtyEndAllConfirmation } from './pty/ResourcePtyPanel'
import React, { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { Popover, PopoverContent } from '@/components/ui/popover'
import { DaemonActionDialog } from '../../shared/useDaemonActions'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { useResourceUsageStatusController } from './use-resource-usage-status-controller'
import { renderResourceUsageStatusTrigger } from './popover/resource-usage-status-trigger'
import * as summary from './popover/resource-usage-popover-summary'
import { renderResourceUsagePopoverBody } from './popover/resource-usage-popover-body'
import * as cleanupPanel from './popover/resource-usage-cleanup-panel'
import { renderResourceUsageKillDialog } from './popover/resource-usage-kill-dialog'
import { HostRecoveryBlock } from './popover/resource-usage-host-notice-row'
import { LocalOnlyGate } from './popover/resource-usage-machine-scope'
import { UsageMachineSwitcher } from '../usage/UsageMachineSwitcher'

export const ResourceUsageStatusSegment = React.memo(
  function ResourceUsageStatusSegment(): React.JSX.Element {
    const t = useTranslate()
    const intlLocale = useIntlLocale()
    const controller = useResourceUsageStatusController()
    const popoverRef = useRef<HTMLDivElement>(null)
    const [endAllConfirmation, setEndAllConfirmation] =
      useState<ResourcePtyEndAllConfirmation | null>(null)
    const {
      open,
      setOpen,
      activeWorktreeId,
      killConfirm,
      setKillConfirm,
      killing,
      setPopoverBodyNode,
      daemonActions,
      resourceSnapshot,
      memoryUnavailable,
      serverEnvironmentId,
      serverProblem,
      spaceScanReady,
      recordFeatureInteraction,
      unifiedRepos,
      teammateRows,
      orphanCount,
      triggerSessionCount,
      memoryMetricCopy,
      ownerSplit,
      commitToneClass,
      commitBadgeLabel,
      daemonUnreachable,
      sessionsOnlyError,
      resourceManagerTooltipLines,
      resourceManagerAriaLabel,
      toggleRepo,
      toggleWorktree,
      navigateToWorktree,
      navigateToTab,
      openChat,
      takeChatOpenedClose,
      sharedAgentUsage,
      deleteWorktree,
      handleOpenWorkspaceCleanup,
      handleKillSession,
      handleKillOrphans,
      endingOrphans,
      runKillConfirmed,
      openSpaceResults
    } = controller

    return (
      <Popover
        open={open}
        onOpenChange={(nextOpen) => {
          if (nextOpen) {
            takeChatOpenedClose()
            recordFeatureInteraction('resource-manager')
          }
          setOpen(nextOpen)
        }}
      >
        {renderResourceUsageStatusTrigger(
          {
            daemonUnreachable,
            resourceManagerAriaLabel,
            spaceScanReady,
            commitToneClass,
            triggerSessionCount,
            orphanCount,
            resourceManagerTooltipLines
          },
          t
        )}

        <PopoverContent
          ref={popoverRef}
          side="top"
          align="end"
          sideOffset={8}
          {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
          className="flex h-[min(40rem,var(--radix-popover-content-available-height))] w-[26rem] max-w-[calc(100vw-2rem)] flex-col"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            if (takeChatOpenedClose()) {
              event.preventDefault()
            }
          }}
          // Why: activating a tab focuses xterm's DOM node; Radix would read that as focus-outside and close. Outside-click and Escape still close.
          onFocusOutside={(event) => event.preventDefault()}
          onInteractOutside={(event) => {
            if (killConfirm || endAllConfirmation) {
              event.preventDefault()
            }
          }}
        >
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
                  <TabsTrigger value="commands">
                    <ListOrdered aria-hidden="true" className="size-3" />
                    {t('heavyCommands.tab', 'Commands')}
                  </TabsTrigger>
                </TabsList>
                <div className="flex items-center">
                  {controller.selectedTab !== 'commands' &&
                    summary.renderResourceUsagePopoverHeaderActions(
                      {
                        daemonActions,
                        beforeMenu: controller.machine.hasOtherMachines && (
                          <UsageMachineSwitcher machine={controller.machine} iconOnly />
                        ),
                        stale:
                          (controller.selectedTab === 'resources' ||
                            controller.selectedTab === 'cleanup') &&
                          !daemonUnreachable &&
                          sessionsOnlyError,
                        staleSince:
                          controller.resourcesObservedAt === null
                            ? null
                            : new Date(controller.resourcesObservedAt).toLocaleTimeString(
                                intlLocale
                              ),
                        onRefresh:
                          controller.selectedTab === 'ptys'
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
                {daemonUnreachable && summary.renderDaemonUnreachableBanner({ daemonActions }, t)}
                {(ownerSplit || serverProblem) && (
                  <div className="min-h-0 max-h-[40%] overflow-y-auto scrollbar-sleek">
                    {summary.renderResourceUsageSummary(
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
                <cleanupPanel.OrphanTerminalsBanner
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
                    sortOption: controller.sortOption,
                    setSortOption: controller.setSortOption,
                    memoryMetricCopy,
                    collapsedRepos: controller.collapsedRepos,
                    toggleRepo,
                    collapsedWorktrees: controller.collapsedWorktrees,
                    activeWorktreeId,
                    toggleWorktree,
                    navigateToWorktree,
                    navigateToTab,
                    openChat,
                    sharedAgentUsage,
                    deleteWorktree,
                    handleKillSession,
                    appCollapsed: controller.appCollapsed,
                    setAppCollapsed: controller.setAppCollapsed,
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
                    onConfirmEndAll={setEndAllConfirmation}
                  />
                </LocalOnlyGate>
              </TabsContent>
              <TabsContent
                value="cleanup"
                className="flex min-h-0 flex-col data-[state=inactive]:hidden"
              >
                <LocalOnlyGate tab="cleanup" controller={controller}>
                  <cleanupPanel.ResourceUsageCleanupPanel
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
            <TabsContent value="commands" className="min-h-0 data-[state=inactive]:hidden">
              <div className="h-full overflow-y-auto scrollbar-sleek">
                {controller.commandViewActive ? (
                  <HeavyCommandPanel compact scope={LOCAL_SETTINGS_HOST_SCOPE} />
                ) : null}
              </div>
            </TabsContent>
          </Tabs>
        </PopoverContent>
        {/* Why: hoisted to a sibling of PopoverContent — nested, the Dialog unmounts with the popover mid-interaction and the kill-confirm flow disappears. */}
        {renderResourceUsageKillDialog(
          {
            killConfirm,
            setKillConfirm,
            killing,
            runKillConfirmed
          },
          t
        )}
        <Dialog
          open={endAllConfirmation !== null}
          onOpenChange={(next) => {
            if (!next) {
              setEndAllConfirmation(null)
            }
          }}
        >
          <DialogContent
            size="confirm"
            initialFocus="cancel"
            className="z-[80]"
            overlayClassName="z-[80]"
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              popoverRef.current
                ?.querySelector<HTMLElement>('[data-resource-pty-body]')
                ?.focus({ preventScroll: true })
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {t('resourceManager.pty.endAllConfirmTitle', 'End all terminals?')}
              </DialogTitle>
              <DialogDescription>
                {!!endAllConfirmation?.runningCount && (
                  <>
                    {t(
                      'resourceManager.pty.endAllRunningCount',
                      '{{count}} sessions are running agents or other programs.',
                      {
                        count: endAllConfirmation.runningCount,
                        defaultValue_one:
                          '{{count}} session is running an agent or another program.'
                      }
                    )}{' '}
                  </>
                )}
                {!!endAllConfirmation?.unverifiableCount && (
                  <>
                    {t(
                      'resourceManager.pty.endAllUnverifiableCount',
                      "Couldn't check for running work in {{count}} terminals.",
                      {
                        count: endAllConfirmation.unverifiableCount,
                        defaultValue_one: "Couldn't check for running work in {{count}} terminal."
                      }
                    )}{' '}
                  </>
                )}
                {t(
                  'resourceManager.pty.endAllConfirmWarning',
                  'Ending these terminals stops their processes and can lose unsaved work.'
                )}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogCancel />
              <Button
                variant="destructive"
                size="sm"
                disabled={
                  controller.localPtyInventory.sessionsError ||
                  controller.localPtyInventory.rereading
                }
                onClick={() => {
                  if (endAllConfirmation) {
                    setEndAllConfirmation(null)
                    endAllConfirmation.confirm()
                  }
                }}
              >
                {t('resourceManager.pty.endAll', 'End all')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <DaemonActionDialog api={daemonActions} />
      </Popover>
    )
  }
)
