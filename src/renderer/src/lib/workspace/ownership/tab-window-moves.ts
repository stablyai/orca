import {
  workspaceIdentityOf,
  type GroupWindowClaim,
  type WindowOwnershipSnapshot,
  type WorkspaceSplitWindow
} from '#shared/window-ownership/window-claims'
import {
  workspaceWindowKeyOf,
  type TabWindowDestination,
  type TabWindowWorkspace
} from '#shared/window-ownership/tab-window-destinations'
import type {
  WindowDropPoint,
  ClaimResult,
  TabWindowItem,
  WindowMoveTabsRequest
} from '#shared/window-ownership/window-ownership-contracts'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { isBotChatTab } from '@/lib/bots/workspaces/bot-workspace'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { AppState } from '@/store/types'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { beginWebSessionTerminalUserMove } from '@/runtime/hosted-terminals/placement/web-session-terminal-placement'
import { claimWindowItem, releaseWindowItem } from './window-ownership-rpc'

/** Whether no other window can show the tab: a bot's Home, or an Explorer Host file, which main has no record of. */
export function staysInItsWindow(
  tab: Tab,
  state: Parameters<typeof isBotChatTab>[1] & Pick<AppState, 'openFiles'>
): boolean {
  return (
    isBotChatTab(tab, state) ||
    openFileIndex(state.openFiles).get(tab.entityId)?.hostBrowse === true
  )
}

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }
const NO_SPLIT_WINDOWS: readonly WorkspaceSplitWindow[] = []

/** Tab windows holding tabs of this workspace, as main last broadcast them. */
function splitWindowsOfWorkspace(
  snapshot: WindowOwnershipSnapshot,
  workspace: TabWindowWorkspace
): readonly WorkspaceSplitWindow[] {
  return (
    snapshot.splitByWorkspace?.[workspaceIdentityOf(workspace.hostId, workspace.workspaceKey)] ??
    NO_SPLIT_WINDOWS
  )
}

/** The group claims a tab window holds, for Move back and chip placement. */
function groupClaimsOfWindow(
  snapshot: WindowOwnershipSnapshot,
  windowKey: string
): GroupWindowClaim[] {
  const entry = snapshot.claims.find((candidate) => candidate.windowKey === windowKey)
  return (entry?.claims ?? []).filter((claim): claim is GroupWindowClaim => claim.kind === 'group')
}

function groupClaimOf(workspace: TabWindowWorkspace, groupId: string): GroupWindowClaim {
  return {
    kind: 'group',
    hostId: workspace.hostId,
    workspaceKey: workspace.workspaceKey,
    groupId
  }
}

export async function moveTabToNewWindow(
  workspace: TabWindowWorkspace,
  tabId: string,
  dropPoint?: WindowDropPoint
): Promise<ClaimResult> {
  const pendingMove = beginWebSessionTerminalUserMove(workspace.workspaceKey, tabId)
  try {
    const item: TabWindowItem = { kind: 'tab', ...workspace, tabId }
    const result = await callRuntimeRpc(LOCAL_TARGET, 'window.claim', {
      item,
      ...(dropPoint ? { dropPoint } : {}),
      target: 'new-window',
      cause: 'user',
      select: true
    })
    if (result.ok) {
      pendingMove.commit()
    }
    return result
  } finally {
    pendingMove.cancel()
  }
}

export async function moveTabsToWindow(
  workspace: TabWindowWorkspace,
  tabIds: readonly string[],
  windowKey: string
): Promise<ClaimResult> {
  const pendingMoves = tabIds.map((tabId) =>
    beginWebSessionTerminalUserMove(workspace.workspaceKey, tabId)
  )
  try {
    const request: WindowMoveTabsRequest = { ...workspace, tabIds, target: { windowKey } }
    const result = await callRuntimeRpc(LOCAL_TARGET, 'window.moveTabs', request)
    if (result.ok) {
      for (const pendingMove of pendingMoves) {
        pendingMove.commit()
      }
    }
    return result
  } finally {
    for (const pendingMove of pendingMoves) {
      pendingMove.cancel()
    }
  }
}

export async function moveGroupToNewWindow(
  workspace: TabWindowWorkspace,
  groupId: string
): Promise<ClaimResult> {
  return await claimWindowItem(groupClaimOf(workspace, groupId), 'new-window')
}

/** A group into another window: back to the workspace's window drops its claim; a tab window claims it. */
export async function moveGroupToWindow(
  workspace: TabWindowWorkspace,
  groupId: string,
  fromWindowKey: string,
  destination: TabWindowDestination
): Promise<ClaimResult> {
  const claim = groupClaimOf(workspace, groupId)
  if (destination.isWorkspaceWindow) {
    // window.release resolves ok or throws.
    await releaseWindowItem(fromWindowKey, claim)
    return { ok: true, windowKey: destination.windowKey }
  }
  return await claimWindowItem(claim, { windowKey: destination.windowKey })
}

/** Move back: every group the tab window holds returns to the workspace's window, and the window closes. */
export async function moveTabWindowBack(windowKey: string): Promise<void> {
  await releaseWindowItem(windowKey)
}

/**
 * Tab windows whose strip chip sits in this group's strip: at the strip a popped tab came from,
 * else the first visible strip. Only the workspace's own window shows chips.
 */
export function splitWindowsChippedInGroup(
  snapshot: WindowOwnershipSnapshot,
  workspace: TabWindowWorkspace,
  thisWindowKey: string,
  groupId: string,
  visibleGroupIds: ReadonlySet<string>
): WorkspaceSplitWindow[] {
  const splitWindows = splitWindowsOfWorkspace(snapshot, workspace)
  if (splitWindows.length === 0 || workspaceWindowKeyOf(snapshot, workspace) !== thisWindowKey) {
    return []
  }
  const firstVisibleGroupId = visibleGroupIds.values().next().value
  return splitWindows.filter((entry) => {
    if (entry.tabIds.length === 0) {
      return false
    }
    const origin = groupClaimsOfWindow(snapshot, entry.windowKey).find(
      (claim) => claim.returnTo && visibleGroupIds.has(claim.returnTo.groupId)
    )?.returnTo?.groupId
    return (origin ?? firstVisibleGroupId) === groupId
  })
}
