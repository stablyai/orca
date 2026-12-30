import { useWorkspaceColumns } from './WorkspaceColumns'
import { terminalViewMountTabIds } from '../workspace-mounting/terminal-provider-probe-holds'
import { useAnyBrowserGuestNeedsPaint } from '../../browser-pane/host-guest/retention/browser-guest-paint-retention'
import { NativeChatSurfaceHost } from '../../native-chat/pane/routing/NativeChatSurfaceHost'
import { WorktreeSplitSurface } from './TerminalWorktreeSplitSurface'
import { selectParkedEquivalentMountTabIds } from '../workspace-mounting/startup-terminal-tab-hold'
import { hasPendingBackgroundMounts } from '@/store/terminals/mounting/activation-deferred-tab-admission'
import type { TerminalController } from './use-terminal-controller'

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
    workspaceSurfaces
  } = controller
  // Every browser guest has this and TerminalSurface as ancestors; both must allow compositing for remote control to receive frames.
  const retainBrowserGuestPaint = useAnyBrowserGuestNeedsPaint(!effectiveActiveLayout)
  const { frames, toolbar, controls } = useWorkspaceColumns(controller)
  if (!anyMountedWorktreeHasLayout) {
    return null
  }
  const activeChatWorktreeId =
    activeView === 'terminal' && Boolean(effectiveActiveLayout) ? renderedActiveWorktreeId : null
  return (
    <>
      <div
        className={`relative flex flex-1 min-w-0 min-h-0 overflow-hidden${
          effectiveActiveLayout
            ? ''
            : retainBrowserGuestPaint
              ? ' opacity-0 pointer-events-none'
              : ' hidden'
        }`}
      >
        {workspaceSurfaces
          .filter(
            (workspace) =>
              mountedWorktreeIdsRef.current.has(workspace.id) ||
              frames.some((f) => f.id === workspace.id)
          )
          .map((workspace) => {
            const layout = getEffectiveLayoutForWorktree(workspace.id)
            if (!layout) {
              return null
            }
            const frame = frames.find((f) => f.id === workspace.id)
            const isVisible =
              Boolean(frame) ||
              (activeView === 'terminal' && workspace.id === renderedActiveWorktreeId)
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
                frame={toolbar ? frame?.body : undefined}
                focused={workspace.id === renderedActiveWorktreeId}
                layout={layout}
                focusedGroupId={activeGroupIdByWorktree[workspace.id]}
                isVisible={isVisible}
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
        {toolbar}
        {controls}
        <NativeChatSurfaceHost
          visibleIds={frames.map((f) => f.id)}
          activeWorktreeId={activeChatWorktreeId}
          isTerminalViewActive={activeView === 'terminal'}
        />
      </div>
    </>
  )
}
