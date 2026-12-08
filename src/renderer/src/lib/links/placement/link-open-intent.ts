import { collectTabGroupLayoutGroupIds } from '../../../../../shared/workspace-layout/tab-groups/tab-group-moves'
import { resolveLinkOpenSidePlacement } from './adjacent-link-open-group'
import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { FileLinkOpenPlacement } from '../../../../../shared/file-links/file-link-open-placement'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { EditorOpenLinkIntent } from '@/store/slices/editor/types/editor-open-link-intent'

export type LinkOpenIntent = EditorOpenLinkIntent & { initialGroupId?: string }
export type LinkSourceTab = Pick<Tab, 'id' | 'entityId' | 'groupId'> &
  Partial<Pick<Tab, 'contentType' | 'executionHostId'>>
export type LinkSourceState = { unifiedTabsByWorktree?: Record<string, LinkSourceTab[]> }

export type LinkPlacementState = Pick<
  AppState,
  'groupsByWorktree' | 'unifiedTabsByWorktree' | 'layoutByWorktree'
> & {
  settings?: Pick<GlobalSettings, 'fileLinkOpenPlacement'> | null
}

/** The unified tab a link came from; a terminal surface may know only its backing terminal id. */
function findLinkSourceTab(
  tabs: readonly LinkSourceTab[],
  sourceTabId: string
): LinkSourceTab | undefined {
  return (
    tabs.find((tab) => tab.id === sourceTabId) ??
    tabs.find((tab) => tab.contentType === 'terminal' && tab.entityId === sourceTabId)
  )
}

/** Captures a link activation's source at click time, so later focus changes cannot redirect it. */
export function captureLinkOpenIntent(
  state: LinkSourceState,
  workspaceId: string,
  sourceTabId: string | null | undefined,
  options?: { explicitSourceGroup?: boolean; placement?: FileLinkOpenPlacement }
): LinkOpenIntent | null {
  if (!sourceTabId) {
    return null
  }
  const tab = findLinkSourceTab(state.unifiedTabsByWorktree?.[workspaceId] ?? [], sourceTabId)
  if (!tab) {
    return null
  }
  return {
    sourceTabId: tab.id,
    workspaceId,
    hostId: tab.executionHostId ?? null,
    initialGroupId: tab.groupId,
    ...(options?.explicitSourceGroup ? { targetGroupId: tab.groupId } : {}),
    ...(options?.placement ? { placement: options.placement } : {})
  }
}

export function liveLinkOpenGroupIds(
  state: Partial<Pick<LinkPlacementState, 'groupsByWorktree' | 'layoutByWorktree'>>,
  worktreeId: string
): Set<string> {
  const layout = state.layoutByWorktree?.[worktreeId]
  const groupIds = new Set((state.groupsByWorktree?.[worktreeId] ?? []).map((group) => group.id))
  if (!layout) {
    return groupIds
  }
  return new Set([...collectTabGroupLayoutGroupIds(layout)].filter((id) => groupIds.has(id)))
}

export function isLiveLinkOpenGroup(
  state: LinkPlacementState,
  worktreeId: string,
  groupId: string
): boolean {
  return liveLinkOpenGroupIds(state, worktreeId).has(groupId)
}

/** Offer an explicit source target when automatic placement opens beside it. */
export function canOpenLinkInSourceGroup(
  state: Partial<Pick<LinkPlacementState, 'groupsByWorktree' | 'layoutByWorktree'>> &
    LinkSourceState,
  workspaceId: string,
  sourceTabId: string | null | undefined
): boolean {
  const tab = sourceTabId
    ? findLinkSourceTab(state.unifiedTabsByWorktree?.[workspaceId] ?? [], sourceTabId)
    : undefined
  if (!tab) {
    return false
  }
  const placement = resolveLinkOpenSidePlacement({
    layout: state.layoutByWorktree?.[workspaceId],
    groups: state.groupsByWorktree?.[workspaceId] ?? [],
    sourceGroupId: tab.groupId
  })
  return placement !== null && ('split' in placement || placement.groupId !== tab.groupId)
}

export function resolveLinkSourceGroupId(input: {
  intent: LinkOpenIntent | null
  worktreeId: string
  matchesHost: (hostId: ExecutionHostId | null | undefined) => boolean
  tabsById: ReadonlyMap<string, Pick<Tab, 'groupId' | 'executionHostId'>>
  liveGroups: ReadonlySet<string>
  focusedGroupId?: string
}): string | undefined {
  const { intent, worktreeId, matchesHost, tabsById, liveGroups, focusedGroupId } = input
  const source =
    intent?.workspaceId === worktreeId && matchesHost(intent.hostId)
      ? tabsById.get(intent.sourceTabId)
      : undefined
  if (
    source &&
    (source.executionHostId ?? null) === intent?.hostId &&
    liveGroups.has(source.groupId)
  ) {
    return source.groupId
  }
  return focusedGroupId && liveGroups.has(focusedGroupId) ? focusedGroupId : [...liveGroups][0]
}
