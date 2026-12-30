import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { liveLinkOpenGroupIds } from '@/lib/links/placement/link-open-intent'
import type { AppState } from '@/store/types'
import type { OpenFileOptions } from '@/store/slices/editor/types/editor-files-slice'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { selectActiveTabForWorktree } from './active-tab-selection'
import type { TabSplitTarget } from './tabs-slice-contract'

type Placement = { kind: 'group'; groupId: string } | { kind: 'split'; split: TabSplitTarget }

function enabled(state: AppState, worktreeId: string): boolean {
  return (
    state.settings?.separateAgentAndFileTabs === true &&
    state.activeWorktreeId === worktreeId &&
    worktreeId !== FLOATING_TERMINAL_WORKTREE_ID &&
    !isWebClientLocation()
  )
}

export function shouldPlaceExplorerFile(
  state: AppState,
  worktreeId: string,
  options: OpenFileOptions | undefined
): boolean {
  return (
    options?.fromExplorer === true &&
    !options.targetGroupId &&
    (options.selection ?? 'focus') === 'focus' &&
    (options.placementWorkspaceId ?? worktreeId) === worktreeId &&
    enabled(state, worktreeId)
  )
}

export function explorerFilePlacement(
  state: AppState,
  worktreeId: string,
  fileId: string,
  options: OpenFileOptions | undefined
): Placement | undefined {
  return shouldPlaceExplorerFile(state, worktreeId, options)
    ? agentFilePlacement(state, worktreeId, { fileId })
    : undefined
}

export function newAgentPlacement(
  state: AppState,
  worktreeId: string,
  sourceGroupId: string | undefined,
  preferAgentGroup: boolean | undefined
): { targetGroupId?: string; split?: TabSplitTarget } {
  const placement =
    preferAgentGroup && enabled(state, worktreeId)
      ? agentFilePlacement(state, worktreeId, { agent: true, sourceGroupId })
      : undefined
  return {
    targetGroupId: placement?.kind === 'group' ? placement.groupId : sourceGroupId,
    split: placement?.kind === 'split' ? placement.split : undefined
  }
}

function agentFilePlacement(
  state: AppState,
  worktreeId: string,
  opening: { fileId: string } | { agent: true; sourceGroupId?: string }
): Placement | undefined {
  const active = selectActiveTabForWorktree(state, worktreeId)
  if (!active) {
    return
  }
  const live = liveLinkOpenGroupIds(state, worktreeId)
  if (!live.has(active.groupId)) {
    return
  }
  const tabs = state.unifiedTabsByWorktree[worktreeId]
  const terminals = state.tabsByWorktree[worktreeId] ?? []
  if ('fileId' in opening) {
    const fromAgent =
      active.contentType === 'agent-session' ||
      (active.contentType === 'terminal' &&
        terminals.some((tab) => tab.id === active.entityId && tab.launchAgent))
    if (!fromAgent && active.contentType !== 'editor') {
      return
    }
    const existing = tabs.filter(
      (tab) =>
        tab.contentType === 'editor' && tab.entityId === opening.fileId && live.has(tab.groupId)
    )
    if (existing.length) {
      const tab = existing.find((item) => item.groupId === active.groupId) ?? existing[0]
      return { kind: 'group', groupId: tab.groupId }
    }
    // Existing editor groups already have visible-then-recent routing.
    if (!fromAgent) {
      return
    }
  } else {
    if (
      active.contentType !== 'editor' ||
      (opening.sourceGroupId && opening.sourceGroupId !== active.groupId)
    ) {
      return
    }
    const agentTerminals = new Set(terminals.filter((tab) => tab.launchAgent).map((tab) => tab.id))
    const agents = tabs.filter(
      (tab) =>
        tab.groupId !== active.groupId &&
        live.has(tab.groupId) &&
        (tab.contentType === 'agent-session' ||
          (tab.contentType === 'terminal' && agentTerminals.has(tab.entityId)))
    )
    const visible = new Set(state.groupsByWorktree[worktreeId].map((group) => group.activeTabId))
    const groupId = (agents.find((tab) => visible.has(tab.id)) ?? agents[0])?.groupId
    if (groupId) {
      return { kind: 'group', groupId }
    }
  }
  // Never add a third pane to a layout the user already split.
  if (live.size !== 1 || state.layoutByWorktree[worktreeId]?.type !== 'leaf') {
    return
  }
  return { kind: 'split', split: { sourceGroupId: active.groupId, splitDirection: 'right' } }
}
