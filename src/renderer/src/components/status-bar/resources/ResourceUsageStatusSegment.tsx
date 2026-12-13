import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Activity, Sparkles, Terminal } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { ResourcePtyPanel, type ResourcePtyEndAllConfirmation } from './pty/ResourcePtyPanel'
import React, { useMemo, useRef, useState } from 'react'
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
import {
  renderDaemonUnreachableBanner,
  renderResourceUsagePopoverHeaderActions,
  renderResourceUsageSummary
} from './popover/resource-usage-popover-summary'
import { renderResourceUsagePopoverBody } from './popover/resource-usage-popover-body'
import {
  OrphanTerminalsBanner,
  ResourceUsageCleanupPanel
} from './popover/resource-usage-cleanup-panel'
import { renderResourceUsageKillDialog } from './popover/resource-usage-kill-dialog'
import { useResourceFleets } from './fleet/use-resource-fleets'
import { resourceFleetPicks } from './fleet/resource-fleet-picks'
import { ResourceUsageHostOverview } from './popover/resource-usage-host-overview'
import { useResourcePickedHost } from './use-resource-picked-host'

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
      sortOption,
      setSortOption,
      collapsedRepos,
      collapsedWorktrees,
      appCollapsed,
      setAppCollapsed,
      activeWorktreeId,
      killConfirm,
      setKillConfirm,
      killing,
      setPopoverBodyNode,
      daemonActions,
      resourceSnapshot,
      memoryUnavailable,
      runtimeHostResources,
      spaceScanReady,
      recordFeatureInteraction,
      hostGroups,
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
    const fleets = useResourceFleets(open)
    const picks = useMemo(() => resourceFleetPicks(fleets), [fleets])
    const picked = useResourcePickedHost(hostGroups, fleets, picks)
    const { hostGroup, isLocal } = picked
    // Terminals with no tab are this computer's daemon's.
    const localOrphanCount = isLocal ? orphanCount : 0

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
              <div className="flex h-10 shrink-0 items-stretch gap-4 border-b border-border px-3">
                <TabsList variant="line" size="header">
                  <TabsTrigger value="resources">
                    <Activity aria-hidden="true" className="size-3" />
                    {t('resourceManager.resources', 'Resources')}
                  </TabsTrigger>
                  <TabsTrigger value="ptys">
                    <Terminal aria-hidden="true" className="size-3" />
                    {t('resourceManager.ptys', 'PTYs')}
                    {isLocal && controller.localPtyInventory.observedAt !== null && (
                      <span className="font-normal text-muted-foreground tabular-nums">
                        {controller.localPtyInventory.sessionInventory.count}
                      </span>
                    )}
                  </TabsTrigger>
                  <TabsTrigger value="cleanup">
                    <Sparkles aria-hidden="true" className="size-3" />
                    {t('resourceManager.cleanup.tab', 'Cleanup')}
                    {localOrphanCount > 0 ? (
                      <span className="rounded-full bg-status-warning-background px-1.5 py-0.5 text-[10px] leading-none font-semibold text-status-warning-text tabular-nums">
                        {localOrphanCount}
                      </span>
                    ) : spaceScanReady ? (
                      <span className="size-1.5 rounded-full bg-theme-accent" aria-hidden />
                    ) : null}
                  </TabsTrigger>
                </TabsList>
                <div className="min-w-0 flex-1" />
                <div className="flex items-center">
                  {renderResourceUsagePopoverHeaderActions(
                    {
                      daemonActions,
                      stale:
                        (controller.selectedTab === 'resources' ||
                          controller.selectedTab === 'cleanup') &&
                        !daemonUnreachable &&
                        sessionsOnlyError,
                      staleSince:
                        controller.resourcesObservedAt === null
                          ? null
                          : new Date(controller.resourcesObservedAt).toLocaleTimeString(intlLocale),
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
                {daemonUnreachable && renderDaemonUnreachableBanner({ daemonActions }, t)}
                <ResourceUsageHostOverview
                  app={resourceSnapshot?.app ?? null}
                  appCollapsed={appCollapsed}
                  onToggleApp={() => setAppCollapsed((v) => !v)}
                  localAgentMemory={ownerSplit?.agents.memory ?? 0}
                  groups={hostGroups}
                  fleets={fleets}
                  picks={picks}
                  picked={picked}
                />
                {isLocal && ownerSplit && (
                  <div className="min-h-0 max-h-[40%] overflow-y-auto scrollbar-sleek">
                    {renderResourceUsageSummary(
                      {
                        ownerSplit,
                        hostTotalMemory: resourceSnapshot?.host.totalMemory,
                        commitBadgeLabel,
                        commitToneClass
                      },
                      t
                    )}
                  </div>
                )}
                <OrphanTerminalsBanner
                  orphanCount={localOrphanCount}
                  endingOrphans={endingOrphans}
                  onEndOrphans={handleKillOrphans}
                  onOpenCleanup={() => controller.setSelectedTab('cleanup')}
                  t={t}
                />
                {renderResourceUsagePopoverBody(
                  {
                    setPopoverBodyNode,
                    hostGroup,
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
                    daemonUnreachable,
                    runtimeHostResources
                  },
                  t
                )}
              </TabsContent>
              <TabsContent value="ptys" className="min-h-0 data-[state=inactive]:hidden">
                {isLocal ? (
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
                ) : (
                  <p className="px-3 py-3 text-xs text-muted-foreground">
                    {t(
                      'resourceManager.pty.localOnly',
                      'PTYs on {{host}} are not listed here yet; this tab covers this computer only.',
                      { host: hostGroup?.label ?? '' }
                    )}
                  </p>
                )}
              </TabsContent>
              <TabsContent
                value="cleanup"
                className="flex min-h-0 flex-col data-[state=inactive]:hidden"
              >
                <ResourceUsageCleanupPanel
                  orphanCount={localOrphanCount}
                  endingOrphans={endingOrphans}
                  actionError={controller.actionError}
                  onEndOrphans={handleKillOrphans}
                  onOpenWorkspaceCleanup={handleOpenWorkspaceCleanup}
                  onOpenSpaceResults={openSpaceResults}
                  t={t}
                />
              </TabsContent>
            </div>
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
