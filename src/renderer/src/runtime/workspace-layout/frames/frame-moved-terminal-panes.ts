import { moveNativeChatPaneDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-move'
import {
  forgetPaneDraftMove,
  pendingPaneDraftMoves,
  pendingPaneDraftRecoveries
} from '@/components/native-chat/drafts/native-chat-pane-draft-moves'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { AppState } from '@/store/types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import {
  isTerminalLeafMoveRequest,
  terminalLeafMovePaneKeys
} from '../../../../../shared/workspace-layout/terminal-topology/terminal-leaf-move'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'

/** Another client may have moved the pane again, including back to the original tab. */
export function recoverFramePaneDrafts(
  cache: WorkspaceLayoutCache,
  changed: readonly string[]
): void {
  const recoveries = pendingPaneDraftRecoveries()
  if (!recoveries.size) {
    return
  }
  for (const [from, { worktreeId, ptyId }] of recoveries) {
    if (!changed.includes(worktreeId)) {
      continue
    }
    const source = parsePaneKey(from)
    const target = cache[worktreeId]?.tabs.find((tab) =>
      tab.terminal?.panes.some((pane) => pane.leafId === source?.leafId)
    )
    const binding = target?.terminal?.panes.find((pane) => pane.leafId === source?.leafId)?.ptyId
    if (target && !binding) {
      continue
    }
    if (source && target && source.tabId !== target.entityId && binding === ptyId) {
      const move = {
        worktreeId,
        sourceTabId: source.tabId,
        targetTabId: target.entityId,
        leafId: source.leafId,
        ptyId
      }
      if (isTerminalLeafMoveRequest(move)) {
        moveNativeChatPaneDraft(move)
      }
    }
    if (!pendingPaneDraftMoves().has(from)) {
      forgetPaneDraftMove(from)
    }
  }
}

/** Follow the published owner even when the move reply was lost or another client moved it again. */
export function followFramePaneMoves(
  before: Pick<AppState, 'terminalLayoutsByTabId' | 'tabsByWorktree'>,
  after: Pick<AppState, 'terminalLayoutsByTabId' | 'transferAgentPaneAuthority'>,
  cache: WorkspaceLayoutCache,
  workspaces: readonly string[]
): void {
  for (const worktreeId of workspaces) {
    const tabs = before.tabsByWorktree[worktreeId]
    const published = cache[worktreeId]
    if (!tabs?.length || !published) {
      continue
    }
    let departed: Map<string, { sourceTabId: string; ptyId: string }> | undefined
    for (const { id } of tabs) {
      const previous = before.terminalLayoutsByTabId[id]
      const current = after.terminalLayoutsByTabId[id]
      if (!previous?.ptyIdsByLeafId || previous.root === current?.root) {
        continue
      }
      const remaining = current?.root && new Set(collectLeafIds(current.root))
      for (const leafId in previous.ptyIdsByLeafId) {
        if (remaining?.has(leafId)) {
          continue
        }
        departed ??= new Map()
        departed.set(leafId, { sourceTabId: id, ptyId: previous.ptyIdsByLeafId[leafId] })
      }
    }
    if (!departed) {
      continue
    }
    for (const tab of published.tabs) {
      for (const { leafId, ptyId } of tab.terminal?.panes ?? []) {
        const source = departed.get(leafId)
        if (!source || !ptyId || ptyId !== source.ptyId) {
          continue
        }
        const move = { ...source, worktreeId, leafId, targetTabId: tab.entityId }
        if (isTerminalLeafMoveRequest(move)) {
          const { from, to } = terminalLeafMovePaneKeys(move)
          after.transferAgentPaneAuthority({ fromPaneKey: from, toPaneKey: to, ptyId })
          moveNativeChatPaneDraft(move)
        }
      }
    }
  }
}
