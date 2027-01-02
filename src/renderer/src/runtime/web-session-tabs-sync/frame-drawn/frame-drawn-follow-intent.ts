// Pending explicit `navigationIntent: 'follow'` targets for frame-drawn paired server workspaces.
// Leaf module so both snapshot application and frame-patch selection can share target resolution without cycles.

import { findTabByIdOrChatAlias } from '#shared/agent-session/view/structured-agent-session-tab'
import type { BrowserPage } from '#shared/browser/workspaces/browser-workspace-types'
import type { RuntimeMobileSessionClientTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import type { TerminalLayoutSnapshot } from '#shared/workspace-layout/terminal-tab-types'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { collectLeafIds } from '#shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { ownedEditorFileId } from '#shared/workspace-session/workspace-session-pane-ownership'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'

export type FrameDrawnFollowTarget =
  | { kind: 'terminal'; desktopTabId: string; leafId?: string }
  | { kind: 'agent-session'; hostTabId: string; sessionId: string }
  | {
      kind: 'browser'
      hostTabId: string
      browserWorkspaceId: string
      browserPageId: string | null
    }
  | { kind: 'editor'; hostTabId: string; filePath: string }

type PendingFrameDrawnFollow = {
  environmentId: string
  worktreeId: string
  target: FrameDrawnFollowTarget
  selection: string
  recordedAt: number
  expiresAt?: number
}

/** Drop unfulfilled frame-drawn follow intents after this window so a missing/moved tab cannot steal focus later. */
export const FRAME_DRAWN_FOLLOW_INTENT_TTL_MS = 15_000
const MAX_PENDING_FRAME_DRAWN_FOLLOWS = 256

const pendingFollowByWorktree = new Map<string, PendingFrameDrawnFollow>()

export function workspaceFollowSelectionKey(
  state: {
    activeGroupIdByWorktree: Readonly<Record<string, string | undefined>>
    groupsByWorktree: Readonly<Record<string, readonly TabGroup[] | undefined>>
    terminalLayoutsByTabId: Readonly<Record<string, TerminalLayoutSnapshot | undefined>>
  },
  worktreeId: string
): string {
  const groups = (state.groupsByWorktree[worktreeId] ?? []).map((group) => {
    const leaf = group.activeTabId
      ? (state.terminalLayoutsByTabId[group.activeTabId]?.activeLeafId ?? '')
      : ''
    return `${group.id}:${group.activeTabId ?? ''}:${leaf}`
  })
  return `${state.activeGroupIdByWorktree[worktreeId] ?? ''}|${groups.join(',')}`
}

export function toFrameDrawnFollowTarget(
  tab: RuntimeMobileSessionClientTab
): FrameDrawnFollowTarget {
  switch (tab.type) {
    case 'terminal':
      return {
        kind: 'terminal',
        desktopTabId: toWebTerminalSurfaceTabId(tab.parentTabId),
        leafId: tab.leafId
      }
    case 'agent-session':
      return {
        kind: 'agent-session',
        hostTabId: tab.id,
        sessionId: tab.sessionId
      }
    case 'browser':
      return {
        kind: 'browser',
        hostTabId: tab.id,
        browserWorkspaceId: tab.browserWorkspaceId,
        browserPageId: tab.browserPageId
      }
    case 'markdown':
    case 'file':
      return {
        kind: 'editor',
        hostTabId: tab.id,
        filePath: tab.filePath
      }
  }
}

type DrawnTerminalState = {
  unifiedTabsByWorktree: Readonly<Record<string, readonly Tab[] | undefined>>
  terminalLayoutsByTabId: Readonly<Record<string, TerminalLayoutSnapshot | undefined>>
}

/** The terminal's tab, or null while its pane tree lacks the named pane. A tab with no tree yet resolves: selecting it mounts its panes. */
export function resolveDrawnTerminalTab(
  state: DrawnTerminalState,
  worktreeId: string,
  terminalTabId: string,
  leafId?: string | null
): Tab | null {
  const root = state.terminalLayoutsByTabId[terminalTabId]?.root
  if (leafId && root && !collectLeafIds(root).includes(leafId)) {
    return null
  }
  return (
    state.unifiedTabsByWorktree[worktreeId]?.find(
      (tab) =>
        tab.id === terminalTabId ||
        (tab.contentType === 'terminal' && tab.entityId === terminalTabId)
    ) ?? null
  )
}

export function resolveFrameDrawnFollowTab(
  state: DrawnTerminalState & {
    browserPagesByWorkspace: Readonly<Record<string, readonly BrowserPage[] | undefined>>
  },
  worktreeId: string,
  environmentId: string,
  target: FrameDrawnFollowTarget
): Tab | null {
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  if (tabs.length === 0) {
    return null
  }
  switch (target.kind) {
    case 'terminal':
      return resolveDrawnTerminalTab(state, worktreeId, target.desktopTabId, target.leafId)
    case 'agent-session':
      return (
        findTabByIdOrChatAlias(tabs, target.hostTabId) ??
        tabs.find(
          (tab) => tab.contentType === 'agent-session' && tab.entityId === target.sessionId
        ) ??
        null
      )
    case 'browser': {
      const direct =
        tabs.find((tab) => tab.id === target.hostTabId) ??
        tabs.find(
          (tab) => tab.contentType === 'browser' && tab.entityId === target.browserWorkspaceId
        )
      if (direct || !target.browserPageId) {
        return direct ?? null
      }
      return (
        tabs.find(
          (tab) =>
            tab.contentType === 'browser' &&
            (state.browserPagesByWorkspace[tab.entityId] ?? []).some(
              (page) => page.id === target.browserPageId
            )
        ) ?? null
      )
    }
    case 'editor': {
      const direct = tabs.find((tab) => tab.id === target.hostTabId)
      if (direct) {
        return direct
      }
      const ownedId = ownedEditorFileId(target.filePath, worktreeId, environmentId)
      return (
        tabs.find((tab) => isEditorTabContentType(tab.contentType) && tab.entityId === ownedId) ??
        null
      )
    }
  }
}

export function recordPendingFrameDrawnFollow(entry: PendingFrameDrawnFollow): () => void {
  pendingFollowByWorktree.delete(entry.worktreeId)
  pendingFollowByWorktree.set(entry.worktreeId, entry)
  while (pendingFollowByWorktree.size > MAX_PENDING_FRAME_DRAWN_FOLLOWS) {
    const oldest = pendingFollowByWorktree.keys().next()
    if (oldest.done || oldest.value === entry.worktreeId) {
      break
    }
    pendingFollowByWorktree.delete(oldest.value)
  }
  return () => {
    if (pendingFollowByWorktree.get(entry.worktreeId) === entry) {
      pendingFollowByWorktree.delete(entry.worktreeId)
    }
  }
}

export function pendingFrameDrawnFollows(): PendingFrameDrawnFollow[] {
  return [...pendingFollowByWorktree.values()]
}

export function clearPendingFrameDrawnFollow(worktreeId: string): void {
  pendingFollowByWorktree.delete(worktreeId)
}

export function clearPendingFrameDrawnFollowsForEnvironment(environmentId: string): void {
  for (const [worktreeId, entry] of pendingFollowByWorktree) {
    if (entry.environmentId === environmentId) {
      pendingFollowByWorktree.delete(worktreeId)
    }
  }
}

export function resetPendingFrameDrawnFollowsForTests(): void {
  pendingFollowByWorktree.clear()
}
