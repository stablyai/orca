import type { CreateWebRuntimeSessionTerminalArgs } from '../creation/terminal-create-contracts'
import {
  focusCreatedTerminalIfActive,
  type TerminalCreateSelection
} from './web-runtime-terminal-placement-focus'
import { buildFrameDrawnTabSelectionPatch } from '@/store/slices/tabs/frame-drawn-follow-selection'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { insertUnifiedTabAfterAnchor } from '../../../lib/workspace/tabs/unified-tab-anchor-insertion'
import { useAppStore } from '../../../store/index'
import { isServerFrameDrawnWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  forgetWebSessionTerminalPlacement,
  webTerminalMirroredTabId,
  webTerminalPlacementParentTabId
} from './web-session-terminal-placement'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId,
  toWebTerminalSurfaceTabId
} from '../../../../../shared/workspace-layout/terminal-surface-id'
import {
  releaseTerminalCreateSelection as releaseSelection,
  resolveTerminalCreateBatchToken,
  runWithBatchPlacementRepair,
  shouldActivateFrameDrawnCreatedTab,
  waitForEarlierEmptyGroupBatchIds
} from './web-runtime-terminal-create-selection'

export {
  captureTerminalCreateSelection,
  releaseTerminalCreateSelection,
  type TerminalCreateSelection
} from './web-runtime-terminal-placement-focus'

export function publishCreatedTerminalSelectionTabId(
  selection: TerminalCreateSelection | undefined,
  createdTabId: string | undefined
): void {
  if (!createdTabId) {
    return
  }
  resolveTerminalCreateBatchToken(selection, webTerminalMirroredTabId(createdTabId))
}

const WAIT_FOR_MIRRORED_TAB_TIMEOUT_MS = 10_000
const SEAM_UNIFIED_TAB_FIELDS = ['unifiedTabsByWorktree'] as const

export async function settleCreatedTerminal(
  environmentId: string,
  args: CreateWebRuntimeSessionTerminalArgs,
  createdTabId: string | undefined,
  selection: TerminalCreateSelection | undefined
): Promise<void> {
  const { worktreeId, targetGroupId, afterTabId, autoFocus } = args
  if (createdTabId && (targetGroupId || afterTabId)) {
    await settleWebRuntimeTerminalPlacement(
      environmentId,
      worktreeId,
      webTerminalPlacementParentTabId(createdTabId),
      {
        groupId: targetGroupId,
        afterTabId,
        activate: args.activate !== false,
        autoFocus,
        selection
      }
    )
  } else if (createdTabId && args.activate !== false) {
    await activateFrameDrawnCreatedTerminal(
      environmentId,
      worktreeId,
      createdTabId,
      selection,
      autoFocus
    )
  } else {
    releaseSelection(selection)
  }
  selection?.settleFocus?.(
    createdTabId && autoFocus === false ? webTerminalMirroredTabId(createdTabId) : null
  )
}

/** Snapshots key mirrored terminals by the parent tab, so an unknown `parent::leaf` anchor resolves to its parent. */
function anchorUnifiedTabId(worktreeId: string, afterTabId: string): string {
  const known = (useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? []).some(
    (tab) => tab.id === afterTabId
  )
  return known || !isWebTerminalSurfaceTabId(afterTabId)
    ? afterTabId
    : webTerminalMirroredTabId(toHostSessionTabId(afterTabId))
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
  selection?: TerminalCreateSelection,
  autoFocus?: boolean
): Promise<void> {
  if (!isServerFrameDrawnWorkspace(environmentId, worktreeId)) {
    releaseSelection(selection)
    return
  }
  const unifiedTabId = webTerminalMirroredTabId(createdTabId)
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
    focusCreatedTerminalIfActive(worktreeId, currentTab, autoFocus)
  } finally {
    releaseSelection(selection)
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
    autoFocus?: boolean
    selection?: TerminalCreateSelection
  }
): Promise<void> {
  const unifiedTabId = toWebTerminalSurfaceTabId(hostTabId)
  resolveTerminalCreateBatchToken(placement.selection, unifiedTabId)
  try {
    const tab = await waitForMirroredTerminalTab(worktreeId, unifiedTabId)
    if (!tab) {
      return
    }
    const frameDrawn = isServerFrameDrawnWorkspace(environmentId, worktreeId)
    const initialState = useAppStore.getState()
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
        focusCreatedTerminalIfActive(worktreeId, tab, placement.autoFocus, targetGroup.id)
      }
    } else if (immediateActivate && frameDrawn) {
      const patch = buildFrameDrawnTabSelectionPatch(initialState, worktreeId, tab)
      if (Object.keys(patch).length > 0) {
        useAppStore.setState(patch)
      }
      focusCreatedTerminalIfActive(worktreeId, tab, placement.autoFocus, targetGroup.id)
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
    focusCreatedTerminalIfActive(worktreeId, currentTab, placement.autoFocus)
  } finally {
    releaseSelection(placement.selection)
    forgetWebSessionTerminalPlacement({ environmentId, worktreeId, hostTabId })
  }
}
