import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { buildFrameDrawnTabSelectionPatch } from '@/store/slices/tabs/frame-drawn-follow-selection'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { insertUnifiedTabAfterAnchor } from '../../../lib/workspace/tabs/unified-tab-anchor-insertion'
import { useAppStore } from '../../../store/index'
import { isServerFrameDrawnWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  forgetWebSessionTerminalPlacement,
  webTerminalPlacementParentTabId
} from './web-session-terminal-placement'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId,
  toWebTerminalSurfaceTabId
} from '../../../../../shared/workspace-layout/terminal-surface-id'

const WAIT_FOR_MIRRORED_TAB_TIMEOUT_MS = 10_000
const SEAM_UNIFIED_TAB_FIELDS = ['unifiedTabsByWorktree'] as const

export type TerminalCreateSelection = {
  readonly key: string
  readonly token: number
  readonly worktreeId: string
  readonly emptyGroupId?: string
  readonly emptyGroupCreatedTabIds?: Set<string>
}

const latestCreateSelectionTokenByWorktree = new Map<string, number>()
const emptyGroupBatchTabsByWorktree = new Map<string, { groupId: string; tabIds: Set<string> }>()
let nextCreateSelectionToken = 0

function frameDrawnSelectionKey(
  state: Pick<AppState, 'activeWorktreeId' | 'activeGroupIdByWorktree' | 'groupsByWorktree'>,
  worktreeId: string
): string {
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const activeGroupId = state.activeGroupIdByWorktree[worktreeId] ?? groups[0]?.id ?? ''
  const activeTabId = groups.find((group) => group.id === activeGroupId)?.activeTabId ?? ''
  return `${state.activeWorktreeId ?? ''}|${activeGroupId}|${activeTabId}`
}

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
          activeGroup.activeTabId === tabId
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

export function captureTerminalCreateSelection(worktreeId: string): TerminalCreateSelection {
  const state = useAppStore.getState()
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const activeGroupId = state.activeGroupIdByWorktree[worktreeId] ?? groups[0]?.id ?? ''
  const activeTabId = groups.find((group) => group.id === activeGroupId)?.activeTabId ?? ''
  const token = ++nextCreateSelectionToken
  latestCreateSelectionTokenByWorktree.set(worktreeId, token)
  if (activeGroupId && !activeTabId) {
    const existing = emptyGroupBatchTabsByWorktree.get(worktreeId)
    const batch =
      existing && existing.groupId === activeGroupId
        ? existing
        : { groupId: activeGroupId, tabIds: new Set<string>() }
    emptyGroupBatchTabsByWorktree.set(worktreeId, batch)
    return {
      key: `${state.activeWorktreeId ?? ''}|${activeGroupId}|${activeTabId}`,
      token,
      worktreeId,
      emptyGroupId: activeGroupId,
      emptyGroupCreatedTabIds: batch.tabIds
    }
  }
  emptyGroupBatchTabsByWorktree.delete(worktreeId)
  return {
    key: `${state.activeWorktreeId ?? ''}|${activeGroupId}|${activeTabId}`,
    token,
    worktreeId
  }
}

export function releaseTerminalCreateSelection(
  selection: TerminalCreateSelection | undefined
): void {
  if (
    selection &&
    latestCreateSelectionTokenByWorktree.get(selection.worktreeId) === selection.token
  ) {
    latestCreateSelectionTokenByWorktree.delete(selection.worktreeId)
    emptyGroupBatchTabsByWorktree.delete(selection.worktreeId)
  }
}

function shouldActivateFrameDrawnCreatedTab(
  worktreeId: string,
  unifiedTabId: string,
  selection: TerminalCreateSelection,
  state: AppState
): boolean {
  selection.emptyGroupCreatedTabIds?.add(unifiedTabId)
  const isLatest = latestCreateSelectionTokenByWorktree.get(worktreeId) === selection.token
  if (isLatest) {
    latestCreateSelectionTokenByWorktree.delete(worktreeId)
    emptyGroupBatchTabsByWorktree.delete(worktreeId)
  } else {
    return false
  }
  if (state.activeWorktreeId !== worktreeId) {
    return false
  }
  const currentKey = frameDrawnSelectionKey(state, worktreeId)
  if (currentKey === selection.key) {
    return true
  }
  // A frame adding tabs to an empty group auto-selects the first tab before settlement runs.
  if (selection.emptyGroupId !== undefined) {
    const prefix = `${worktreeId}|${selection.emptyGroupId}|`
    if (currentKey.startsWith(prefix)) {
      const selectedTabId = currentKey.slice(prefix.length)
      return (
        selectedTabId === unifiedTabId ||
        selection.emptyGroupCreatedTabIds?.has(selectedTabId) === true
      )
    }
  }
  return false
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
  try {
    const tab = await waitForMirroredTerminalTab(worktreeId, unifiedTabId)
    if (!tab) {
      return
    }
    const state = useAppStore.getState()
    const shouldActivate = selection
      ? shouldActivateFrameDrawnCreatedTab(worktreeId, unifiedTabId, selection, state)
      : state.activeWorktreeId === worktreeId
    if (!shouldActivate) {
      return
    }
    const patch = buildFrameDrawnTabSelectionPatch(state, worktreeId, tab)
    if (Object.keys(patch).length > 0) {
      useAppStore.setState(patch)
    }
    focusCreatedTerminalIfActive(worktreeId, tab.id, tab.entityId, tab.groupId)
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
  }
): Promise<void> {
  const unifiedTabId = toWebTerminalSurfaceTabId(hostTabId)
  try {
    const tab = await waitForMirroredTerminalTab(worktreeId, unifiedTabId)
    if (!tab) {
      return
    }
    const anchorId = placement.afterTabId
      ? anchorUnifiedTabId(worktreeId, placement.afterTabId)
      : undefined
    const state = useAppStore.getState()
    const groups = state.groupsByWorktree[worktreeId] ?? []
    // Requested group can close during create; use the anchor’s group as caller placement.
    const targetGroup =
      groups.find((group) => group.id === placement.groupId) ??
      (anchorId === undefined
        ? undefined
        : groups.find((group) => group.tabOrder.includes(anchorId)))
    if (!targetGroup) {
      return
    }
    const frameDrawn = isServerFrameDrawnWorkspace(environmentId, worktreeId)
    // Caller navigation yields to a tab, group, or newer create the user triggered while waiting.
    const activate =
      placement.activate &&
      (!frameDrawn ||
        placement.selection === undefined ||
        shouldActivateFrameDrawnCreatedTab(worktreeId, unifiedTabId, placement.selection, state))
    if (tab.groupId !== targetGroup.id) {
      // Snapshot may beat placement recording; repair through the same client-owned move as user drags.
      state.moveUnifiedTabToGroup(unifiedTabId, targetGroup.id, {
        activate,
        recordInteraction: false
      })
      if (activate) {
        focusCreatedTerminalIfActive(worktreeId, tab.id, tab.entityId, targetGroup.id)
      }
    } else if (activate && frameDrawn) {
      const patch = buildFrameDrawnTabSelectionPatch(state, worktreeId, tab)
      if (Object.keys(patch).length > 0) {
        useAppStore.setState(patch)
      }
      focusCreatedTerminalIfActive(worktreeId, tab.id, tab.entityId, targetGroup.id)
    }
    if (anchorId) {
      // The create caller owns this insertion; subsequent host snapshots preserve client order.
      insertUnifiedTabAfterAnchor(worktreeId, unifiedTabId, anchorId)
    }
  } finally {
    releaseTerminalCreateSelection(placement.selection)
    forgetWebSessionTerminalPlacement({ environmentId, worktreeId, hostTabId })
  }
}
