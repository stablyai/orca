import { moveNativeChatPaneDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-move'
import type { AppState } from '@/store/types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import {
  isTerminalLeafMoveRequest,
  terminalLeafMovePaneKeys
} from '../../../../../shared/workspace-layout/terminal-topology/terminal-leaf-move'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'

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
          moveNativeChatPaneDraft(from, to)
        }
      }
    }
  }
}
