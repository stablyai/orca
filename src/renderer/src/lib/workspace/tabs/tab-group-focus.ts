import { requestBrowserFocus } from '@/components/browser-pane/host-guest/input/browser-focus'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { getTabGroupBodyElement } from '@/components/tab-group/drag/tab-group-panel-split-target'
import { getEffectiveLayoutForWorktree } from '@/components/terminal/workspace-mounting/split-group-mount'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { cancelPendingChatOpen } from '@/lib/agent-session/open/chat-open-intent'
import { isBlankBrowserUrl } from '@/lib/browser/palette/browser-palette-search'
import { resolveBrowserWorkspaceOwner } from '@/lib/browser/workspace/browser-workspace-source-resolution'
import { useAppStore } from '@/store/index'
import {
  toVisibleTabType,
  type TabGroup,
  type TabGroupLayoutNode
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'

const EDITOR_INPUT_SELECTOR =
  '.monaco-editor textarea.inputarea, textarea.inputarea, .ProseMirror[contenteditable="true"], [contenteditable="true"]'
const EPSILON = 1e-6

export type TabGroupFocusDirection = 'left' | 'right'

export type ResolveHorizontalTabGroupInput = {
  layout: TabGroupLayoutNode | null | undefined
  groups: readonly Pick<TabGroup, 'id'>[]
  activeGroupId: string | null | undefined
  direction: TabGroupFocusDirection
}

type LeafRect = {
  groupId: string
  left: number
  right: number
  top: number
  bottom: number
}

function pruneLiveLayout(
  node: TabGroupLayoutNode | null | undefined,
  liveGroupIds: ReadonlySet<string>
): TabGroupLayoutNode | null {
  if (!node) {
    return null
  }
  if (node.type === 'leaf') {
    return liveGroupIds.has(node.groupId) ? node : null
  }
  const first = pruneLiveLayout(node.first, liveGroupIds)
  const second = pruneLiveLayout(node.second, liveGroupIds)
  if (!first) {
    return second
  }
  if (!second) {
    return first
  }
  return { ...node, first, second }
}

function hasHorizontalSplit(node: TabGroupLayoutNode | null): boolean {
  if (!node || node.type === 'leaf') {
    return false
  }
  return (
    node.direction === 'horizontal' ||
    hasHorizontalSplit(node.first) ||
    hasHorizontalSplit(node.second)
  )
}

function collectLeafRects(
  node: TabGroupLayoutNode,
  rect: Omit<LeafRect, 'groupId'>,
  out: LeafRect[]
): void {
  if (node.type === 'leaf') {
    out.push({ groupId: node.groupId, ...rect })
    return
  }
  const rawRatio = typeof node.ratio === 'number' && Number.isFinite(node.ratio) ? node.ratio : 0.5
  const ratio = Math.min(0.95, Math.max(0.05, rawRatio))
  if (node.direction === 'horizontal') {
    const mid = rect.left + (rect.right - rect.left) * ratio
    collectLeafRects(node.first, { ...rect, right: mid }, out)
    collectLeafRects(node.second, { ...rect, left: mid }, out)
    return
  }
  const mid = rect.top + (rect.bottom - rect.top) * ratio
  collectLeafRects(node.first, { ...rect, bottom: mid }, out)
  collectLeafRects(node.second, { ...rect, top: mid }, out)
}

function verticalOverlap(a: LeafRect, b: LeafRect): number {
  return Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
}

function verticalCenter(rect: LeafRect): number {
  return (rect.top + rect.bottom) / 2
}

/** Resolve the nearest split group visually to the left or right; stops at the outer edge. */
export function resolveHorizontalTabGroupId({
  layout,
  groups,
  activeGroupId,
  direction
}: ResolveHorizontalTabGroupInput): string | null {
  const liveGroupIds = new Set(groups.map((group) => group.id))
  if (liveGroupIds.size < 2) {
    return null
  }
  const pruned = pruneLiveLayout(layout, liveGroupIds)
  if (!pruned) {
    return null
  }
  const leafRects: LeafRect[] = []
  collectLeafRects(pruned, { left: 0, right: 1, top: 0, bottom: 1 }, leafRects)
  if (leafRects.length < 2) {
    return null
  }

  const current = activeGroupId
    ? leafRects.find((entry) => entry.groupId === activeGroupId)
    : undefined
  if (!current) {
    const sorted = [...leafRects].sort((a, b) => {
      const edgeDiff = direction === 'left' ? a.left - b.left : b.right - a.right
      if (Math.abs(edgeDiff) > EPSILON) {
        return edgeDiff
      }
      return a.top - b.top
    })
    return sorted[0]?.groupId ?? null
  }

  const candidates = leafRects.filter((candidate) =>
    direction === 'left'
      ? candidate.right <= current.left + EPSILON
      : candidate.left >= current.right - EPSILON
  )
  if (candidates.length === 0) {
    return null
  }

  const currentCenterY = verticalCenter(current)
  candidates.sort((a, b) => {
    const gapA = direction === 'left' ? current.left - a.right : a.left - current.right
    const gapB = direction === 'left' ? current.left - b.right : b.left - current.right
    if (Math.abs(gapA - gapB) > EPSILON) {
      return gapA - gapB
    }
    const overlapDiff = verticalOverlap(current, b) - verticalOverlap(current, a)
    if (Math.abs(overlapDiff) > EPSILON) {
      return overlapDiff
    }
    const centerDiff =
      Math.abs(verticalCenter(a) - currentCenterY) - Math.abs(verticalCenter(b) - currentCenterY)
    if (Math.abs(centerDiff) > EPSILON) {
      return centerDiff
    }
    return a.top - b.top
  })

  return candidates[0]?.groupId ?? null
}

function blurActiveElement(): void {
  if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
    document.activeElement.blur()
  }
}

function focusTabGroupSurface(worktreeId: string, groupId: string): void {
  const state = useAppStore.getState()
  const group = (state.groupsByWorktree[worktreeId] ?? []).find(
    (candidate) => candidate.id === groupId
  )
  const activeTab = group?.activeTabId
    ? (state.unifiedTabsByWorktree[worktreeId] ?? []).find((tab) => tab.id === group.activeTabId)
    : undefined

  if (!activeTab) {
    blurActiveElement()
    return
  }

  if (activeTab.contentType === 'terminal') {
    const activeLeafId = state.terminalLayoutsByTabId[activeTab.entityId]?.activeLeafId ?? null
    focusTerminalTabSurface(activeTab.entityId, activeLeafId)
    return
  }

  if (activeTab.contentType === 'agent-session' || activeTab.contentType === 'room') {
    requestNativeChatComposerFocus(activeTab.id)
    return
  }

  if (activeTab.contentType === 'browser') {
    const workspace = (state.browserTabsByWorktree[worktreeId] ?? []).find(
      (tab) => tab.id === activeTab.entityId
    )
    const pageId = workspace?.activePageId ?? activeTab.entityId
    const page = workspace
      ? (state.browserPagesByWorkspace[workspace.id] ?? []).find(
          (candidate) => candidate.id === pageId
        )
      : undefined
    requestBrowserFocus({
      pageId,
      target: page && isBlankBrowserUrl(page.url) ? 'address-bar' : 'webview'
    })
    return
  }

  if (toVisibleTabType(activeTab.contentType) === 'editor') {
    const body =
      typeof document !== 'undefined' ? getTabGroupBodyElement(groupId, worktreeId) : null
    const editorInput = body?.querySelector<HTMLElement>(EDITOR_INPUT_SELECTOR)
    if (editorInput) {
      editorInput.focus()
      return
    }
  }

  blurActiveElement()
}

export function focusTabGroupInDirection(
  worktreeId: string | null,
  direction: TabGroupFocusDirection,
  options: { sourceBrowserPageId?: string; claimOnly?: boolean } = {}
): boolean {
  const state = useAppStore.getState()
  let resolvedWorktreeId = worktreeId
  let currentGroupId = resolvedWorktreeId
    ? state.activeGroupIdByWorktree[resolvedWorktreeId]
    : undefined

  if (options.sourceBrowserPageId) {
    const owner = resolveBrowserWorkspaceOwner(state, options.sourceBrowserPageId)
    if (owner) {
      const browserTab = (state.unifiedTabsByWorktree[owner.worktreeId] ?? []).find(
        (tab) => tab.contentType === 'browser' && tab.entityId === owner.workspaceId
      )
      if (browserTab) {
        resolvedWorktreeId = owner.worktreeId
        currentGroupId = browserTab.groupId
      }
    }
  }

  if (!resolvedWorktreeId) {
    return false
  }

  const groups = state.groupsByWorktree[resolvedWorktreeId] ?? []
  const liveGroupIds = new Set(groups.map((group) => group.id))
  if (liveGroupIds.size < 2) {
    return false
  }

  const layout = getEffectiveLayoutForWorktree(
    resolvedWorktreeId,
    state.layoutByWorktree,
    state.groupsByWorktree,
    state.activeGroupIdByWorktree
  )
  const pruned = pruneLiveLayout(layout, liveGroupIds)
  if (!hasHorizontalSplit(pruned)) {
    return false
  }
  if (options.claimOnly) {
    return true
  }

  const targetGroupId = resolveHorizontalTabGroupId({
    layout: pruned,
    groups,
    activeGroupId: currentGroupId,
    direction
  })
  if (!targetGroupId) {
    // Still claim the chord at the outer horizontal edge so Terminal/Chat/Editor do not receive stray input.
    return true
  }

  cancelPendingBotThreadOpen()
  cancelPendingChatOpen()
  state.focusGroup(resolvedWorktreeId, targetGroupId)
  focusTabGroupSurface(resolvedWorktreeId, targetGroupId)
  return true
}
