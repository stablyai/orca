import { terminalViewMountTabIds } from '../workspace-mounting/terminal-provider-probe-holds'
import { useAnyBrowserGuestNeedsPaint } from '../../browser-pane/host-guest/retention/browser-guest-paint-retention'
import { NativeChatSurfaceHost } from '../../native-chat/pane/routing/NativeChatSurfaceHost'
import { WorktreeSplitSurface } from './TerminalWorktreeSplitSurface'
import { selectParkedEquivalentMountTabIds } from '../workspace-mounting/startup-terminal-tab-hold'
import { hasPendingBackgroundMounts } from '@/store/terminals/mounting/activation-deferred-tab-admission'
import type { TerminalController } from './use-terminal-controller'
import { useMemo } from 'react'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import {
  createWorkspaceChatSplitSelector,
  workspaceChatSplitFields,
  useWorkspaceChatSplitStore
} from '@/components/native-chat/workspace-split/workspace-chat-split'
import { WorkspaceChatSplitLayout } from '@/components/native-chat/workspace-split/WorkspaceChatSplitLayout'
import { focusWorkspaceChatSplitPane } from '@/components/native-chat/workspace-split/workspace-chat-split-actions'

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
  const split = useWorkspaceChatSplitStore((state) => state.split)
  const ownership = useWindowOwnershipSnapshot()
  const selectSplitEntries = useMemo(
    () => createWorkspaceChatSplitSelector(split, ownership),
    [split, ownership]
  )
  const splitEntries = useAppStoreFieldsWhen(
    !!split,
    workspaceChatSplitFields,
    selectSplitEntries,
    null
  )
  if (!anyMountedWorktreeHasLayout) {
    return null
  }
  const activeChatWorktreeId =
    activeView === 'terminal' && Boolean(effectiveActiveLayout) ? renderedActiveWorktreeId : null
  return (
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
        .filter((workspace) => mountedWorktreeIdsRef.current.has(workspace.id))
        .map((workspace) => {
          const layout = getEffectiveLayoutForWorktree(workspace.id)
          if (!layout) {
            return null
          }
          const isVisible =
            !splitEntries && activeView === 'terminal' && workspace.id === renderedActiveWorktreeId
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
      {split && splitEntries && <WorkspaceChatSplitLayout split={split} entries={splitEntries} />}
      <NativeChatSurfaceHost
        activeWorktreeId={activeChatWorktreeId}
        isTerminalViewActive={activeView === 'terminal'}
        entriesOverride={splitEntries}
        onFocusEntry={splitEntries ? focusWorkspaceChatSplitPane : undefined}
      />
    </div>
  )
}
