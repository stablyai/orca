import { toast } from 'sonner'
import { moveNativeChatPaneDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-move'
import { useAppStore } from '@/store/index'
import {
  holdPaneTabMove,
  reportUnconfirmedPaneMove,
  waitForMovedPane
} from './pending-pane-tab-move'
import type { AppState } from '@/store/types'
import { translate } from '@/i18n/i18n'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { TerminalLeafMoveRequest } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-leaf-move'
import { commitTerminalSurfaceClose } from '@/store/terminals/retirement/terminal-surface-close-intent'
import type { PaneCwdEntry } from '../split/resolve-split-cwd'
import { detachTerminalLayoutLeaf } from '@/lib/terminal/layout/terminal-layout-leaf-detach'
import { moveLeafThroughLayoutOwner } from './terminal-pane-detach-layout-owner'
import {
  isWebTerminalSurfaceTabId,
  toWebTerminalSurfaceTabId
} from '../../../../../../shared/workspace-layout/terminal-surface-id'
import {
  moveWebRuntimeLeafToNewTab,
  settleHostPaneMove
} from '@/runtime/hosted-terminals/actions/web-runtime-leaf-move'
import { resolveHostTabDropTarget } from '@/runtime/web-session-tabs-sync/actions/web-runtime-session-tab-move'

export type TerminalPaneTabDetachStore = Pick<
  AppState,
  | 'closeTab'
  | 'createTab'
  | 'groupsByWorktree'
  | 'reorderUnifiedTabs'
  | 'setActiveTab'
  | 'setActiveTabType'
  | 'setTabLayout'
  | 'syncPaneDetachPtyOwnership'
  | 'tabsByWorktree'
  | 'terminalLayoutsByTabId'
>

type TerminalPaneTabDetachManager = {
  getPanes: () => readonly { id: number }[]
  getLeafId: (paneId: number) => string | null
  detachPaneForExternalMove: (paneId: number) => boolean
}

type SourcePaneCwd = Pick<PaneCwdEntry, 'cwd' | 'deferredSplitSpawn' | 'pendingCwd'> &
  Partial<Pick<PaneCwdEntry, 'confirmed'>>

export type DetachedTerminalPaneTab = {
  tab: TerminalTab
  leafId: string
  ptyId: string | null
}

/** Where a pane's new tab goes; `targetTabId` names a tab another client already drew. */
export type TerminalPaneNewTabTarget = { groupId: string; index?: number; targetTabId?: string }

export type DetachTerminalPaneToNewTab = (
  sourcePaneId: number,
  target: TerminalPaneNewTabTarget
) => Promise<DetachedTerminalPaneTab | null>

function moveCreatedTabToIndex(args: {
  groupId: string
  store: TerminalPaneTabDetachStore
  tabId: string
  targetIndex: number | undefined
  worktreeId: string
  /** Main placed the new tab at this index itself. */
  mainPlaced: boolean
}): void {
  if (args.targetIndex === undefined) {
    return
  }
  const group = args.store.groupsByWorktree[args.worktreeId]?.find(
    (candidate) => candidate.id === args.groupId
  )
  if (!group) {
    return
  }
  const orderWithoutCreatedTab = (group.tabOrder ?? []).filter((id) => id !== args.tabId)
  const insertionIndex = Math.min(Math.max(args.targetIndex, 0), orderWithoutCreatedTab.length)
  const nextOrder = [...orderWithoutCreatedTab]
  nextOrder.splice(insertionIndex, 0, args.tabId)
  args.store.reorderUnifiedTabs(args.groupId, nextOrder, {
    recordInteraction: false,
    layoutOwnerHandled: args.mainPlaced
  })
}

function reportMoveFailed(): void {
  toast.error(translate('terminal.paneMove.failed', "Couldn't move the pane to a new tab."))
}

type DetachTerminalPaneToTabArgs = {
  /** The PTY the source pane's transport is attached to now; it outranks the saved layout. */
  livePtyId?: string | null
  getStore: () => TerminalPaneTabDetachStore
  manager: TerminalPaneTabDetachManager | null
  persistLayoutSnapshot: () => void
  sourcePaneId: number
  sourcePaneCwd?: SourcePaneCwd
  /** The pane's transport is still awaiting its PTY id from a spawn or reattach. */
  sourceConnectPending?: boolean
  sourceTabId: string
  targetGroupId: string
  targetIndex?: number
  /** The new tab's id when another client already drew the tab; else one is minted. */
  targetTabId?: string
  worktreeId: string
}

/** Main commits leaf/binding/pane records before target tab creation so reattach cannot race another owner (STA-9259). After commitment the window only rolls forward. */
export async function detachTerminalPaneToTab(
  args: DetachTerminalPaneToTabArgs
): Promise<DetachedTerminalPaneTab | null> {
  const leafId = args.manager?.getLeafId(args.sourcePaneId)
  if (!leafId) {
    return null
  }
  const release = holdPaneTabMove(
    args.getStore(),
    args.worktreeId,
    args.sourceTabId,
    leafId,
    args.livePtyId
  )
  if (!release) {
    return null
  }
  let result: DetachedTerminalPaneTab | null | 'unconfirmed' = 'unconfirmed'
  try {
    result = await moveLeafToNewTab(args, leafId)
    return result === 'unconfirmed' ? null : result
  } finally {
    release(result === 'unconfirmed' ? result : undefined)
  }
}

async function moveLeafToNewTab(
  args: DetachTerminalPaneToTabArgs,
  leafId: string
): Promise<DetachedTerminalPaneTab | null | 'unconfirmed'> {
  const initialStore = args.getStore()
  const targetGroupExists =
    initialStore.groupsByWorktree[args.worktreeId]?.some(
      (group) => group.id === args.targetGroupId
    ) ?? false
  if (!args.manager || !targetGroupExists || args.manager.getPanes().length <= 1) {
    return null
  }
  const persistedPtyId =
    initialStore.terminalLayoutsByTabId[args.sourceTabId]?.ptyIdsByLeafId?.[leafId]
  const cwdDeferred = Boolean(
    args.sourcePaneCwd?.pendingCwd || args.sourcePaneCwd?.deferredSplitSpawn
  )
  // A late source spawn would bind SOURCE:leaf and graft the moved leaf back beside its duplicate.
  if ((cwdDeferred || args.sourceConnectPending) && !persistedPtyId && !args.livePtyId) {
    return null
  }

  const livePtyId = args.livePtyId ?? persistedPtyId ?? null
  const paneMoveHost = null
  args.persistLayoutSnapshot()
  const request: TerminalLeafMoveRequest = {
    worktreeId: args.worktreeId,
    sourceTabId: args.sourceTabId,
    // Why: a mirrored host tab's local id derives from the host id, so the next snapshot finds this tab.
    targetTabId: paneMoveHost
      ? toWebTerminalSurfaceTabId(createBrowserUuid())
      : (args.targetTabId ?? createBrowserUuid()),
    leafId,
    ptyId: livePtyId
  }
  if (paneMoveHost) {
    const placement = await resolveHostTabDropTarget(paneMoveHost, {
      worktreeId: args.worktreeId,
      tabId: request.targetTabId,
      targetGroupId: args.targetGroupId,
      ...(args.targetIndex !== undefined ? { index: args.targetIndex } : {})
    })
    // Why: the host's snapshot push can land before its reply and would leave nothing to detach, so
    // the window moves first. The call is dispatched before the move's layout pushes, so the host
    // sees the move first.
    const hostMove = moveWebRuntimeLeafToNewTab(paneMoveHost, request, placement)
    const applied = applyMove(args, request, false, request.ptyId)
    void hostMove
      .then((outcome) => settleHostPaneMove(paneMoveHost, request, outcome, applied !== null))
      .catch((error: unknown) => console.warn('[terminal-pane-detach] move not settled', error))
    return applied
  }
  // Main moves the pane and names the new tab.
  const answer = await moveLeafThroughLayoutOwner(
    request,
    { groupId: args.targetGroupId, index: args.targetIndex },
    args.sourcePaneCwd?.cwd
  ).catch((error: unknown) => {
    console.warn('[terminal-pane-detach] main did not answer the move', error)
    return null
  })
  if (!answer) {
    const { worktreeId, sourceTabId, ptyId } = request
    const tab = await waitForMovedPane({ worktreeId, sourceTabId, leafId, ptyId })
    if (!tab) {
      if (!args.targetTabId) {
        reportUnconfirmedPaneMove()
      }
      return 'unconfirmed'
    }
    // The frame owns both trees now. Detaching again could close the tab that received the pane.
    moveNativeChatPaneDraft({ ...request, targetTabId: tab.id })
    const state = useAppStore.getState()
    if (state.activeWorktreeId === worktreeId && state.activeTabId === sourceTabId) {
      args.getStore().setActiveTab(tab.id)
    }
    return { tab, leafId, ptyId }
  }
  if (answer.status === 'moved') {
    const moved = answer.tabId ? { ...request, targetTabId: answer.tabId } : request
    return applyMove(args, moved, true, answer.ptyId)
  }
  if (answer.status === 'not_held') {
    return applyMove(args, request, false, request.ptyId)
  }
  // Failed persistence rolls main back; unknown outcomes fault persistence and reload converges on main’s committed side.
  console.warn('[terminal-pane-detach] main did not move the pane', answer)
  // A move another client asked for is refused to that client; this window's user did not drag it.
  if (!args.targetTabId) {
    reportMoveFailed()
  }
  return null
}

/** Applies the move here; the pane is found by its leaf, since its pane id may have changed. */
function applyMove(
  args: DetachTerminalPaneToTabArgs,
  request: TerminalLeafMoveRequest,
  mainMoved: boolean,
  ptyId: string | null
): DetachedTerminalPaneTab | null {
  const { leafId, sourceTabId, targetTabId, worktreeId } = request
  const { manager } = args
  const panes = manager?.getPanes() ?? []
  const paneId = panes.find((pane) => manager?.getLeafId(pane.id) === leafId)?.id
  const sourceLayout = args.getStore().terminalLayoutsByTabId[sourceTabId]
  // A sibling closed meanwhile, so the pane takes the whole source layout and the source tab closes.
  const lastPane = panes.length === 1
  const split = lastPane ? null : detachTerminalLayoutLeaf(sourceLayout, leafId)
  const movedLayout = lastPane ? sourceLayout : split?.detachedLayout
  // Compute handoff before removing the source pane; its close must detach listeners without killing the PTY.
  if (
    !manager ||
    paneId === undefined ||
    !movedLayout ||
    (!lastPane && !manager.detachPaneForExternalMove(paneId))
  ) {
    // If source removal failed or the pane/tab vanished, close main’s otherwise-empty target through normal tab-close routing.
    if (mainMoved) {
      commitTerminalSurfaceClose(worktreeId, { kind: 'tab', tabId: targetTabId }, 'cleanup')
    }
    return null
  }
  const detachedLayout = ptyId
    ? { ...movedLayout, ptyIdsByLeafId: { ...movedLayout.ptyIdsByLeafId, [leafId]: ptyId } }
    : movedLayout

  const latestStore = args.getStore()
  const sourceShellOverride = latestStore.tabsByWorktree[worktreeId]?.find(
    (candidate) => candidate.id === sourceTabId
  )?.shellOverride
  // The reply runs after the frame with main's new tab, which may have drawn it.
  const frameDrawn = mainMoved
    ? latestStore.tabsByWorktree[worktreeId]?.find((candidate) => candidate.id === targetTabId)
    : undefined
  const tab =
    frameDrawn ??
    latestStore.createTab(worktreeId, args.targetGroupId, sourceShellOverride, {
      id: targetTabId,
      ...(isWebTerminalSurfaceTabId(targetTabId) ? { mirroredHostTab: true } : {}),
      activate: true,
      ...(detachedLayout.chatLeafId ? { viewMode: 'chat' as const } : {}),
      initialPtyId: ptyId ?? undefined,
      ...(!ptyId
        ? {
            pendingActivationSpawn: true,
            ...(args.sourcePaneCwd?.cwd ? { startupCwd: args.sourcePaneCwd.cwd } : {})
          }
        : { initialLeafId: leafId }),
      recordInteraction: true,
      // Why: a dropped pane lands where it was dropped, never moved by automatic placement.
      placementFixed: true
    })
  const afterCreateStore = args.getStore()
  // Main's frame drew the tab where main placed it; the window places it only when it drew it.
  if (!frameDrawn) {
    moveCreatedTabToIndex({
      groupId: args.targetGroupId,
      store: afterCreateStore,
      tabId: tab.id,
      targetIndex: args.targetIndex,
      worktreeId,
      mainPlaced: mainMoved
    })
  }
  if (split) {
    afterCreateStore.setTabLayout(sourceTabId, split.sourceLayout)
  }
  afterCreateStore.setTabLayout(tab.id, detachedLayout)
  afterCreateStore.syncPaneDetachPtyOwnership({
    detachedLeafId: leafId,
    detachedPtyId: ptyId,
    sourceLayout: split?.sourceLayout ?? { root: null, activeLeafId: null, expandedLeafId: null },
    sourceTabId,
    targetTabId: tab.id
  })
  moveNativeChatPaneDraft({ ...request, targetTabId: tab.id, ptyId })
  if (!split) {
    // The new tab reattaches the PTY, so the source tab's close must not kill it.
    afterCreateStore.closeTab(sourceTabId, {
      reason: 'cleanup',
      recordInteraction: false,
      captureRecentlyClosed: false,
      localPtyTeardownOwnedExternally: true
    })
  }
  afterCreateStore.setActiveTab(tab.id)
  afterCreateStore.setActiveTabType('terminal', worktreeId)

  return { tab, leafId, ptyId }
}
