import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { isTabCreateMenuOpen } from '@/lib/workspace/tabs/use-tab-create-menu-body-flag'
import { isFocusInOverlayOwner } from '@/lib/overlay-interaction/overlay-focus-ownership'
import { buildFrameDrawnTabSelectionPatch } from '@/store/slices/tabs/frame-drawn-follow-selection'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { insertUnifiedTabAfterAnchor } from '../../../lib/workspace/tabs/unified-tab-anchor-insertion'
import { useAppStore } from '../../../store/index'
import { notePaneStartedOnServer } from '../creation/pane-started-on-server'
import { isServerFrameDrawnWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  forgetWebSessionTerminalPlacement,
  hasPendingWebSessionTerminalUserMove,
  hasWebSessionTerminalUserMovedSince,
  waitForPendingWebSessionTerminalUserMoves,
  webTerminalPlacementParentTabId
} from './web-session-terminal-placement'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId,
  toWebTerminalSurfaceTabId
} from '#shared/workspace-layout/terminal-surface-id'
import {
  captureTerminalCreateSelection,
  releaseTerminalCreateSelection,
  resolveTerminalCreateBatchToken,
  runWithBatchPlacementRepair,
  shouldActivateFrameDrawnCreatedTab,
  waitForEarlierEmptyGroupBatchIds,
  type TerminalCreateSelection
} from './web-runtime-terminal-create-selection'

export { captureTerminalCreateSelection, releaseTerminalCreateSelection }

export function publishCreatedTerminalSelectionTabId(
  selection: TerminalCreateSelection | undefined,
  createdTabId: string | undefined,
  createdLeafId: string | undefined
): void {
  notePaneStartedOnServer(createdLeafId)
  if (!createdTabId) {
    return
  }
  resolveTerminalCreateBatchToken(
    selection,
    toWebTerminalSurfaceTabId(webTerminalPlacementParentTabId(createdTabId))
  )
}

const WAIT_FOR_MIRRORED_TAB_TIMEOUT_MS = 10_000
const SEAM_UNIFIED_TAB_FIELDS = ['unifiedTabsByWorktree'] as const

function focusCreatedTerminalIfActive(
  worktreeId: string,
  tabId: string,
  terminalTabId: string,
  groupId: string
): void {
  if (
    useAppStore.getState().activeWorktreeId === worktreeId &&
    typeof window !== 'undefined' &&
    typeof requestAnimationFrame === 'function'
  ) {
    focusTerminalTabSurface(terminalTabId, undefined, {
      shouldFocus: () => {
        const latest = useAppStore.getState()
        const activeGroup = latest.groupsByWorktree[worktreeId]?.find(
          (group) => group.id === latest.activeGroupIdByWorktree[worktreeId]
        )
        return (
          latest.activeWorktreeId === worktreeId &&
          activeGroup?.id === groupId &&
          activeGroup.activeTabId === tabId &&
          // A focused menu or dialog can open while the remote terminal is starting.
          !isTabCreateMenuOpen() &&
          !isFocusInOverlayOwner()
        )
      }
    })
  }
}

/** Snapshots key mirrored terminals by the parent tab, so an unknown `parent::leaf` anchor resolves to its parent. */
function anchorUnifiedTabId(worktreeId: string, afterTabId: string): string {
  const known = (useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? []).some(
    (tab) => tab.id === afterTabId
  )
  return known || !isWebTerminalSurfaceTabId(afterTabId)
    ? afterTabId
    : toWebTerminalSurfaceTabId(webTerminalPlacementParentTabId(toHostSessionTabId(afterTabId)))
}

/** The mirrored tab of a host terminal once it is drawn; null if it never is within timeout. */
async function waitForMirroredTerminalTab(worktreeId: string, unifiedTabId: string) {
  const findTab = () =>
    (useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? []).find(
      (tab) => tab.id === unifiedTabId
    )
  const immediate = findTab()
  if (immediate) {
    return immediate
  }
  if (typeof useAppStore.subscribeKeys !== 'function') {
    const deadline = Date.now() + WAIT_FOR_MIRRORED_TAB_TIMEOUT_MS
    while (!findTab() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    return findTab() ?? null
  }
  return await new Promise<ReturnType<typeof findTab> | null>((resolve) => {
    let settled = false
    const finish = (tab: ReturnType<typeof findTab> | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      unsubscribe()
      resolve(tab)
    }
    const timer = setTimeout(() => finish(findTab() ?? null), WAIT_FOR_MIRRORED_TAB_TIMEOUT_MS)
    const unsubscribe = subscribeAppStoreKeys(SEAM_UNIFIED_TAB_FIELDS, () => {
      const found = findTab()
      if (found) {
        finish(found)
      }
    })
    // Re-check after subscribing in case the tab arrived before the listener attached.
    const found = findTab()
    if (found) {
      finish(found)
    }
  })
}

/** Show a created terminal in a frame-drawn workspace, which never reads the mirror's focus intent. */
export async function activateFrameDrawnCreatedTerminal(
  environmentId: string,
  worktreeId: string,
  createdTabId: string,
  selection?: TerminalCreateSelection
): Promise<void> {
  if (!isServerFrameDrawnWorkspace(environmentId, worktreeId)) {
    releaseTerminalCreateSelection(selection)
    return
  }
  const unifiedTabId = toWebTerminalSurfaceTabId(webTerminalPlacementParentTabId(createdTabId))
  resolveTerminalCreateBatchToken(selection, unifiedTabId)
  try {
    const tab = await waitForMirroredTerminalTab(worktreeId, unifiedTabId)
    if (!tab) {
      return
    }
    const batchWaitClean = selection
      ? await waitForEarlierEmptyGroupBatchIds(worktreeId, unifiedTabId, selection)
      : true
    if (!isServerFrameDrawnWorkspace(environmentId, worktreeId)) {
      return
    }
    const state = useAppStore.getState()
    const currentTab = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
      (candidate) => candidate.id === unifiedTabId
    )
    if (!currentTab) {
      return
    }
    const shouldActivate = selection
      ? batchWaitClean &&
        shouldActivateFrameDrawnCreatedTab(worktreeId, unifiedTabId, selection, state)
      : state.activeWorktreeId === worktreeId
    if (!shouldActivate) {
      return
    }
    const patch = buildFrameDrawnTabSelectionPatch(state, worktreeId, currentTab)
    if (Object.keys(patch).length > 0) {
      useAppStore.setState(patch)
    }
    focusCreatedTerminalIfActive(worktreeId, currentTab.id, currentTab.entityId, currentTab.groupId)
  } finally {
    releaseTerminalCreateSelection(selection)
  }
}

/** Settle the placement once the mirrored tab exists, then consume the record. */
export async function settleWebRuntimeTerminalPlacement(
  environmentId: string,
  worktreeId: string,
  hostTabId: string,
  placement: {
    groupId?: string
    afterTabId?: string
    activate: boolean
    selection?: TerminalCreateSelection
    createMoveSeq?: number
  }
): Promise<void> {
  const unifiedTabId = toWebTerminalSurfaceTabId(hostTabId)
  resolveTerminalCreateBatchToken(placement.selection, unifiedTabId)
  const userMoved = (): boolean =>
    placement.createMoveSeq !== undefined &&
    hasWebSessionTerminalUserMovedSince({
      worktreeId,
      hostTabId,
      sinceSeq: placement.createMoveSeq
    })
  const skipForInFlightUserMove = async (): Promise<boolean> =>
    !(await waitForPendingWebSessionTerminalUserMoves({
      worktreeId,
      hostTabId,
      sinceSeq: placement.createMoveSeq
    })) || userMoved()
  try {
    if (
      userMoved() ||
      (hasPendingWebSessionTerminalUserMove({ worktreeId, hostTabId }) &&
        (await skipForInFlightUserMove()))
    ) {
      return
    }
    if (!(await waitForMirroredTerminalTab(worktreeId, unifiedTabId))) {
      return
    }
    if (
      userMoved() ||
      (hasPendingWebSessionTerminalUserMove({ worktreeId, hostTabId }) &&
        (await skipForInFlightUserMove()))
    ) {
      return
    }
    const frameDrawn = isServerFrameDrawnWorkspace(environmentId, worktreeId)
    const initialState = useAppStore.getState()
    const tab = (initialState.unifiedTabsByWorktree[worktreeId] ?? []).find(
      (candidate) => candidate.id === unifiedTabId
    )
    if (!tab) {
      return
    }
    const anchorId = placement.afterTabId
      ? anchorUnifiedTabId(worktreeId, placement.afterTabId)
      : undefined
    const groups = initialState.groupsByWorktree[worktreeId] ?? []
    // Requested group can close during create; use the anchor’s group as caller placement.
    const targetGroup =
      groups.find((group) => group.id === placement.groupId) ??
      (anchorId === undefined
        ? undefined
        : groups.find((group) => group.tabOrder.includes(anchorId)))
    if (!targetGroup) {
      return
    }
    const deferBatchActivation = Boolean(
      frameDrawn && placement.activate && placement.selection?.emptyGroupBatch
    )
    // Caller navigation yields to a tab, group, or newer create the user triggered while waiting.
    const immediateActivate =
      !deferBatchActivation &&
      placement.activate &&
      (!frameDrawn ||
        placement.selection === undefined ||
        shouldActivateFrameDrawnCreatedTab(
          worktreeId,
          unifiedTabId,
          placement.selection,
          initialState
        ))
    if (tab.groupId !== targetGroup.id) {
      // Snapshot may beat placement recording; repair through the same client-owned move as user drags.
      runWithBatchPlacementRepair(placement.selection, () => {
        initialState.moveUnifiedTabToGroup(unifiedTabId, targetGroup.id, {
          activate: immediateActivate,
          recordInteraction: false
        })
      })
      if (immediateActivate) {
        focusCreatedTerminalIfActive(worktreeId, tab.id, tab.entityId, targetGroup.id)
      }
    } else if (immediateActivate && frameDrawn) {
      const patch = buildFrameDrawnTabSelectionPatch(initialState, worktreeId, tab)
      if (Object.keys(patch).length > 0) {
        useAppStore.setState(patch)
      }
      focusCreatedTerminalIfActive(worktreeId, tab.id, tab.entityId, targetGroup.id)
    }
    if (anchorId) {
      // The create caller owns this insertion; subsequent host snapshots preserve client order.
      insertUnifiedTabAfterAnchor(worktreeId, unifiedTabId, anchorId)
    }
    forgetWebSessionTerminalPlacement({ environmentId, worktreeId, hostTabId })
    if (!deferBatchActivation || !placement.selection) {
      return
    }
    const batchWaitClean = await waitForEarlierEmptyGroupBatchIds(
      worktreeId,
      unifiedTabId,
      placement.selection
    )
    if (!isServerFrameDrawnWorkspace(environmentId, worktreeId)) {
      return
    }
    const state = useAppStore.getState()
    const currentTab = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
      (candidate) => candidate.id === unifiedTabId
    )
    if (
      !currentTab ||
      !batchWaitClean ||
      !shouldActivateFrameDrawnCreatedTab(worktreeId, unifiedTabId, placement.selection, state)
    ) {
      return
    }
    const patch = buildFrameDrawnTabSelectionPatch(state, worktreeId, currentTab)
    if (Object.keys(patch).length > 0) {
      useAppStore.setState(patch)
    }
    focusCreatedTerminalIfActive(worktreeId, currentTab.id, currentTab.entityId, currentTab.groupId)
  } finally {
    releaseTerminalCreateSelection(placement.selection)
    forgetWebSessionTerminalPlacement({ environmentId, worktreeId, hostTabId })
  }
}
