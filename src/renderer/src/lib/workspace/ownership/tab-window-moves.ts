import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type GroupWindowClaim,
  type WindowClaim,
  type WindowOwnershipSnapshot,
  type WorkspaceSplitWindow
} from '../../../../../shared/window-ownership/window-claims'
import type {
  ClaimResult,
  TabWindowItem,
  WindowMoveTabsRequest
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { claimWindowItem, releaseWindowItem } from './window-ownership-rpc'

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }
const NO_SPLIT_WINDOWS: readonly WorkspaceSplitWindow[] = []

export type TabWindowWorkspace = {
  readonly hostId: ExecutionHostId
  readonly workspaceKey: string
}

/** Where a tab or group can go besides a new window: the workspace's window and its tab windows. */
export type TabWindowDestination = {
  readonly windowKey: string
  /** The workspace's own window rather than one of its tab windows. */
  readonly isWorkspaceWindow: boolean
}

function isGroupClaimOf(claim: WindowClaim, workspace: TabWindowWorkspace): boolean {
  return (
    claim.kind === 'group' &&
    claim.hostId === workspace.hostId &&
    claim.workspaceKey === workspace.workspaceKey
  )
}

/** Window keys of the tab windows holding groups of this workspace, in window-number order. */
export function tabWindowKeysOfWorkspace(
  snapshot: WindowOwnershipSnapshot,
  workspace: TabWindowWorkspace
): string[] {
  const keys: string[] = []
  for (const entry of snapshot.claims) {
    if (
      entry.claims.length > 0 &&
      entry.claims.every((claim) => isGroupClaimOf(claim, workspace))
    ) {
      keys.push(entry.windowKey)
    }
  }
  return keys
}

/** The window that draws the workspace's unclaimed groups. */
export function workspaceWindowKeyOf(
  snapshot: WindowOwnershipSnapshot,
  workspace: TabWindowWorkspace
): string {
  return (
    snapshot.ownerByWorkspace[workspaceIdentityOf(workspace.hostId, workspace.workspaceKey)] ??
    MAIN_WINDOW_KEY
  )
}

/** Move to Window targets seen from `fromWindowKey`: other tab windows of the workspace, then its own window. */
export function tabWindowDestinations(
  snapshot: WindowOwnershipSnapshot,
  workspace: TabWindowWorkspace,
  fromWindowKey: string
): TabWindowDestination[] {
  const destinations: TabWindowDestination[] = tabWindowKeysOfWorkspace(snapshot, workspace)
    .filter((windowKey) => windowKey !== fromWindowKey)
    .map((windowKey) => ({ windowKey, isWorkspaceWindow: false }))
  const workspaceWindowKey = workspaceWindowKeyOf(snapshot, workspace)
  if (workspaceWindowKey !== fromWindowKey) {
    destinations.push({ windowKey: workspaceWindowKey, isWorkspaceWindow: true })
  }
  return destinations
}

/** Tab windows holding tabs of this workspace, as main last broadcast them. */
export function splitWindowsOfWorkspace(
  snapshot: WindowOwnershipSnapshot,
  workspace: TabWindowWorkspace
): readonly WorkspaceSplitWindow[] {
  return (
    snapshot.splitByWorkspace?.[workspaceIdentityOf(workspace.hostId, workspace.workspaceKey)] ??
    NO_SPLIT_WINDOWS
  )
}

/** The group claims a tab window holds, for Move back and chip placement. */
export function groupClaimsOfWindow(
  snapshot: WindowOwnershipSnapshot,
  windowKey: string
): GroupWindowClaim[] {
  const entry = snapshot.claims.find((candidate) => candidate.windowKey === windowKey)
  return (entry?.claims ?? []).filter((claim): claim is GroupWindowClaim => claim.kind === 'group')
}

export function groupClaimOf(workspace: TabWindowWorkspace, groupId: string): GroupWindowClaim {
  return {
    kind: 'group',
    hostId: workspace.hostId,
    workspaceKey: workspace.workspaceKey,
    groupId
  }
}

export async function moveTabToNewWindow(
  workspace: TabWindowWorkspace,
  tabId: string
): Promise<ClaimResult> {
  const item: TabWindowItem = { kind: 'tab', ...workspace, tabId }
  return await callRuntimeRpc<ClaimResult>(LOCAL_TARGET, 'window.claim', {
    item,
    target: 'new-window',
    cause: 'user',
    select: true
  })
}

export async function moveTabsToWindow(
  workspace: TabWindowWorkspace,
  tabIds: readonly string[],
  windowKey: string
): Promise<ClaimResult> {
  const request: WindowMoveTabsRequest = { ...workspace, tabIds, target: { windowKey } }
  return await callRuntimeRpc<ClaimResult>(LOCAL_TARGET, 'window.moveTabs', request)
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
    const released = await releaseWindowItem(fromWindowKey, claim)
    return released
      ? { ok: true, windowKey: destination.windowKey }
      : { ok: false, code: 'commit_failed' }
  }
  return await claimWindowItem(claim, { windowKey: destination.windowKey })
}

/** Move back: every group the tab window holds returns to the workspace's window, and the window closes. */
export async function moveTabWindowBack(windowKey: string): Promise<boolean> {
  return await releaseWindowItem(windowKey)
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

/**
 * The window drawing a tab of a split workspace when it is not this one; null when this window draws it.
 * undefined when the workspace has no tab windows, so callers keep the workspace-level marker.
 */
export function splitTabMarkerWindowKey(
  snapshot: WindowOwnershipSnapshot,
  workspace: TabWindowWorkspace,
  tabId: string,
  thisWindowKey: string
): string | null | undefined {
  const splitWindows = splitWindowsOfWorkspace(snapshot, workspace)
  if (splitWindows.length === 0) {
    return undefined
  }
  const holder =
    splitWindows.find((entry) => entry.tabIds.includes(tabId))?.windowKey ??
    workspaceWindowKeyOf(snapshot, workspace)
  return holder === thisWindowKey ? null : holder
}
