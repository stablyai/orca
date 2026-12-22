import { isBotChatTab } from '@/components/bots/bot-workspace'
import { useAppStore } from '@/store/index'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { isDesktopCreatedTabInFrameDrawnServerWorkspace } from '@/store/workspace-layout/frames/frame-drawn-desktop-created-tabs'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { WindowOwnershipSnapshot } from '../../../../../shared/window-ownership/window-claims'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import {
  currentWindowKey,
  currentWindowKind,
  useWindowOwnershipSnapshot,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  tabWindowDestinations,
  type TabWindowDestination,
  type TabWindowWorkspace
} from '../../../../../shared/window-ownership/tab-window-destinations'

type TabWindowMenuModelBase = {
  readonly workspace: TabWindowWorkspace
  readonly groupId: string
  readonly thisWindowKey: string
  readonly snapshot: WindowOwnershipSnapshot
  readonly canMoveToNewWindow: boolean
  readonly destinations: readonly TabWindowDestination[]
}

export type TabWindowMenuModel =
  | (TabWindowMenuModelBase & { readonly scope: 'tab'; readonly tabId: string })
  | (TabWindowMenuModelBase & { readonly scope: 'group' })

function findWorktreeOfGroup(
  groupsByWorktree: ReturnType<typeof useAppStore.getState>['groupsByWorktree'],
  groupId: string
): string | null {
  for (const [worktreeId, groups] of ownWorkspaceEntries(groupsByWorktree)) {
    if (groups.some((group) => group.id === groupId)) {
      return worktreeId
    }
  }
  return null
}

type TabWindowMenuArgs = {
  worktreeId?: string
  tabId: string | null
  groupId: string
  scope: 'tab' | 'group'
}

/** Reads once per menu open; the menu content only mounts while open. */
export function useTabWindowMenuModel(args: TabWindowMenuArgs): TabWindowMenuModel | null {
  return buildTabWindowMenuModel(useWindowOwnershipSnapshot(), args)
}

export function buildTabWindowMenuModel(
  snapshot: WindowOwnershipSnapshot,
  { worktreeId: knownWorktreeId, tabId, groupId, scope }: TabWindowMenuArgs
): TabWindowMenuModel | null {
  const state = useAppStore.getState()
  const hasOwnershipBridge = typeof window !== 'undefined' && Boolean(window.api?.ownership)
  const worktreeId = knownWorktreeId ?? findWorktreeOfGroup(state.groupsByWorktree, groupId)
  if (!hasOwnershipBridge || !worktreeId || worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return null
  }
  // A desktop-only tab in a server-drawn workspace is not in main's layout, so main cannot move it.
  if (
    scope === 'tab' &&
    (!tabId || isDesktopCreatedTabInFrameDrawnServerWorkspace(worktreeId, tabId))
  ) {
    return null
  }
  // B7: a bot's locked Home tab stays in the home's window; popping out the bot moves it instead.
  const workspaceTabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  if (scope === 'tab') {
    const targetTab = workspaceTabs.find((candidate) => candidate.id === tabId)
    if (targetTab && isBotChatTab(targetTab, state)) {
      return null
    }
  } else if (
    workspaceTabs.some(
      (candidate) => candidate.groupId === groupId && isBotChatTab(candidate, state)
    )
  ) {
    return null
  }
  const hostId = getResolvedExecutionHostIdForWorktree(state, worktreeId)
  if (!hostId) {
    return null
  }
  const workspace: TabWindowWorkspace = workspaceRefForRenderer(worktreeId, hostId)
  const thisWindowKey = currentWindowKey()
  const inTabWindow = currentWindowKind() === 'tab'
  // A tab window's store holds only its own groups, so these counts are this window's.
  const windowGroupCount = state.groupsByWorktree[worktreeId]?.length ?? 0
  const windowTabCount = state.unifiedTabsByWorktree[worktreeId]?.length ?? 0
  const isLastInTabWindow =
    inTabWindow && (scope === 'group' ? windowGroupCount : windowTabCount) <= 1
  const base: TabWindowMenuModelBase = {
    workspace,
    groupId,
    thisWindowKey,
    snapshot,
    canMoveToNewWindow: !isLastInTabWindow,
    destinations: tabWindowDestinations(snapshot, workspace, thisWindowKey)
  }
  return scope === 'tab' && tabId ? { ...base, scope, tabId } : { ...base, scope: 'group' }
}
