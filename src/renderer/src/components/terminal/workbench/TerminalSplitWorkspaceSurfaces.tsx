import { useMemo } from 'react'
import { computeWorkspaceGridViewCellRects } from '@/lib/workspace/grid-view/workspace-grid-view-cell-rects'
import { isWorkspaceGridViewShown } from '@/lib/workspace/grid-view/workspace-grid-view-membership'
import { terminalViewMountTabIds } from '../workspace-mounting/terminal-provider-probe-holds'
import { useAnyBrowserGuestNeedsPaint } from '../../browser-pane/host-guest/retention/browser-guest-paint-retention'
import { NativeChatSurfaceHost } from '../../native-chat/pane/routing/NativeChatSurfaceHost'
import { WorktreeSplitSurface } from './TerminalWorktreeSplitSurface'
import { selectParkedEquivalentMountTabIds } from '../workspace-mounting/startup-terminal-tab-hold'
import { hasPendingBackgroundMounts } from '../workspace-mounting/activation-deferred-tab-admission'
import type { TerminalController } from './use-terminal-controller'
import { WorkspaceGridViewEmptyCell } from '../../workspace-grid-view/WorkspaceGridViewEmptyCell'

export function TerminalSplitWorkspaceSurfaces({
  controller
}: {
  controller: TerminalController
}): React.JSX.Element | null {
  const {
    activationDeferredMountTabIdsByWorktreeRef,
    activeGroupIdByWorktree,
    activeView,
    activityTerminalPortals,
    anyMountedWorktreeHasLayout,
    backgroundMountTabIdsByWorktreeRef,
    probeHoldsByWorktreeRef,
    effectiveActiveLayout,
    effectiveParkedTerminalWorktreeIds,
    forceParkedTerminalWorktreeIds,
    getEffectiveLayoutForWorktree,
    prewarmLeasesRef,
    measurableBackgroundWorktreeIdsRef,
    mountedWorktreeIdsRef,
    renderedActiveWorktreeId,
    startupTerminalTabHold,
    visibleWorkspaceIds,
    workspaceSurfaces
  } = controller
  // Every browser guest has this and TerminalSurface as ancestors; both must allow compositing for remote control to receive frames.
  const retainBrowserGuestPaint = useAnyBrowserGuestNeedsPaint(!effectiveActiveLayout)
  const isGridViewVisible = isWorkspaceGridViewShown(activeView, visibleWorkspaceIds)
  const gridViewCellRects = useMemo(
    () => (isGridViewVisible ? computeWorkspaceGridViewCellRects(visibleWorkspaceIds.length) : []),
    [isGridViewVisible, visibleWorkspaceIds.length]
  )
  // Why the grid view stays shown without a layout: opening an empty member can seed its first
  // tab asynchronously, and the other cells must not vanish meanwhile.
  if (!anyMountedWorktreeHasLayout && !isGridViewVisible) {
    return null
  }
  const activeChatWorktreeId =
    activeView === 'terminal' && Boolean(effectiveActiveLayout) ? renderedActiveWorktreeId : null
  const gridViewCellRectFor = (workspaceId: string) =>
    gridViewCellRects[visibleWorkspaceIds.indexOf(workspaceId)] ?? null
  const renderedWorkspaceIds = new Set<string>()
  const mountedWorkspaceIds = new Set<string>()
  return (
    <div
      className={`relative flex flex-1 min-w-0 min-h-0 overflow-hidden${
        effectiveActiveLayout || isGridViewVisible
          ? ''
          : retainBrowserGuestPaint
            ? ' opacity-0 pointer-events-none'
            : ' hidden'
      }`}
    >
      {workspaceSurfaces
        .filter((workspace) => mountedWorktreeIdsRef.current.has(workspace.id))
        .map((workspace) => {
          mountedWorkspaceIds.add(workspace.id)
          const layout = getEffectiveLayoutForWorktree(workspace.id)
          if (!layout) {
            return null
          }
          renderedWorkspaceIds.add(workspace.id)
          const isVisible = activeView === 'terminal' && visibleWorkspaceIds.includes(workspace.id)
          const shouldMeasureHiddenWorktree =
            !isVisible && measurableBackgroundWorktreeIdsRef.current.has(workspace.id)
          const shouldColdParkTerminalPanes =
            !isVisible &&
            !shouldMeasureHiddenWorktree &&
            effectiveParkedTerminalWorktreeIds.has(workspace.id)
          return (
            <WorktreeSplitSurface
              key={`tab-groups-${workspace.id}`}
              worktreeId={workspace.id}
              worktreePath={workspace.path}
              layout={layout}
              focusedGroupId={activeGroupIdByWorktree[workspace.id]}
              isVisible={isVisible}
              isFocused={isVisible && workspace.id === renderedActiveWorktreeId}
              gridViewCellRect={isGridViewVisible ? gridViewCellRectFor(workspace.id) : null}
              shouldMeasureHiddenWorktree={shouldMeasureHiddenWorktree}
              prewarmStage={
                shouldMeasureHiddenWorktree
                  ? (prewarmLeasesRef.current.get(workspace.id) ?? null)
                  : null
              }
              shouldColdParkTerminalPanes={shouldColdParkTerminalPanes}
              isForceParked={forceParkedTerminalWorktreeIds.has(workspace.id)}
              activityTerminalPortals={activityTerminalPortals}
              backgroundMountTabIds={terminalViewMountTabIds(
                probeHoldsByWorktreeRef.current,
                backgroundMountTabIdsByWorktreeRef.current,
                workspace.id
              )}
              hasPendingBackgroundMounts={hasPendingBackgroundMounts(
                backgroundMountTabIdsByWorktreeRef.current.get(workspace.id) ?? null
              )}
              activationDeferredMountTabIds={selectParkedEquivalentMountTabIds(
                activationDeferredMountTabIdsByWorktreeRef.current.get(workspace.id),
                startupTerminalTabHold,
                workspace.id
              )}
            />
          )
        })}
      {isGridViewVisible
        ? workspaceSurfaces
            .filter(
              (workspace) =>
                visibleWorkspaceIds.includes(workspace.id) &&
                !renderedWorkspaceIds.has(workspace.id)
            )
            .map((workspace) => {
              const rect = gridViewCellRectFor(workspace.id)
              const isFocused = workspace.id === renderedActiveWorktreeId
              return rect ? (
                <WorkspaceGridViewEmptyCell
                  key={`grid-view-empty-${workspace.id}`}
                  workspaceId={workspace.id}
                  workspacePath={workspace.path}
                  rect={rect}
                  isFocused={isFocused}
                  // Why unmounted counts as opening: a restored member mounts only once startup
                  // releases its terminal hold, and offering to open it before then is wrong.
                  isOpening={isFocused || !mountedWorkspaceIds.has(workspace.id)}
                />
              ) : null
            })
        : null}
      <NativeChatSurfaceHost
        activeWorktreeId={activeChatWorktreeId}
        isTerminalViewActive={activeView === 'terminal'}
        gridViewPeerIds={
          isGridViewVisible
            ? visibleWorkspaceIds.filter(
                (id) => id !== renderedActiveWorktreeId && renderedWorkspaceIds.has(id)
              )
            : undefined
        }
      />
    </div>
  )
}
