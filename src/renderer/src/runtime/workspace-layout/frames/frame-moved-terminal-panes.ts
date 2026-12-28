import { moveNativeChatPaneDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-move'
import { load } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import {
  forgetPaneDraftMove,
  onPaneDraftsLoaded,
  pendingPaneDraftMoves,
  pendingPaneDraftRecoveries,
  preparePaneDraftMove,
  withPaneDraftMarkers,
  reservePreviousPaneDraft
} from '@/store/native-chat/drafts/native-chat-pane-draft-moves'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { AppState } from '@/store/types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import {
  isTerminalLeafMoveRequest,
  terminalLeafMovePaneKeys
} from '../../../../../shared/workspace-layout/terminal-topology/terminal-leaf-move'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'

/** Draft loading and the first layout snapshot can finish in either order. */
export function recoverLatePaneDrafts(
  cache: { readonly current: WorkspaceLayoutCache },
  shown: ReadonlySet<string>,
  liveStore: () => false | AppState
): () => void {
  return onPaneDraftsLoaded(() => {
    const state = liveStore()
    if (state && shown.size) {
      recoverFramePaneDrafts(cache.current, shown, state.transferAgentPaneAuthority)
    }
  })
}

/** Another client may have moved the pane again, including back to the original tab. */
export const recoverFramePaneDrafts = withPaneDraftMarkers(recoverDrafts)
function recoverDrafts(
  cache: WorkspaceLayoutCache,
  changed: readonly string[] | ReadonlySet<string>,
  transferAuthority?: AppState['transferAgentPaneAuthority']
): void {
  const recoveries = pendingPaneDraftRecoveries()
  // A saved draft can carry a newer owner than a checkpoint read before hydration.
  if (!recoveries.size || !load.hydrated || load.gaveUp) {
    return
  }
  for (const worktreeId of changed) {
    const candidates = recoveries.keysFor(worktreeId)
    if (!candidates.size) {
      continue
    }
    const owners = new Map<string, { tabId: string; ptyId: string; host: string } | null>()
    for (const tab of cache[worktreeId]?.tabs ?? []) {
      for (const { leafId, ptyId } of tab.terminal?.panes ?? []) {
        owners.set(
          leafId,
          !ptyId || owners.has(leafId)
            ? null
            : { tabId: tab.entityId, ptyId, host: tab.executionHostId }
        )
      }
    }
    for (const from of candidates) {
      const source = parsePaneKey(from)
      const target = source && owners.get(source.leafId)
      const { ptyId, executionHostId, awaitingBinding } = recoveries.get(from)!
      // An empty binding can be followed by a separate handle frame.
      if (target === null || (executionHostId && target && target.host !== executionHostId)) {
        continue
      }
      if (
        source &&
        target &&
        source.tabId !== target.tabId &&
        (!executionHostId || target.ptyId !== ptyId) &&
        reservePreviousPaneDraft(from)
      ) {
        continue
      }
      if (
        executionHostId &&
        source &&
        target &&
        source.tabId !== target.tabId &&
        target.ptyId === ptyId
      ) {
        const move = {
          worktreeId,
          sourceTabId: source.tabId,
          targetTabId: target.tabId,
          leafId: source.leafId,
          ptyId: target.ptyId
        }
        if (isTerminalLeafMoveRequest(move)) {
          if (awaitingBinding) {
            const { to } = terminalLeafMovePaneKeys(move)
            transferAuthority?.({ fromPaneKey: from, toPaneKey: to, ptyId: target.ptyId })
          }
          moveNativeChatPaneDraft(move, target.host)
        }
      }
      if (!pendingPaneDraftMoves().has(from)) {
        forgetPaneDraftMove(from)
      }
    }
  }
}

/** Follow the published owner even when the move reply was lost or another client moved it again. */
export const followFramePaneMoves = withPaneDraftMarkers(followMoves)
function followMoves(
  before: Pick<AppState, 'terminalLayoutsByTabId' | 'tabsByWorktree' | 'unifiedTabsByWorktree'>,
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
    const hosts = new Map(
      (before.unifiedTabsByWorktree[worktreeId] ?? [])
        .filter((tab) => tab.contentType === 'terminal')
        .map((tab) => [tab.entityId, tab.executionHostId])
    )
    for (const tab of published.tabs) {
      for (const { leafId, ptyId } of tab.terminal?.panes ?? []) {
        const source = departed.get(leafId)
        if (
          !source ||
          hosts.get(source.sourceTabId) !== tab.executionHostId ||
          (ptyId && ptyId !== source.ptyId)
        ) {
          continue
        }
        const move = { ...source, worktreeId, leafId, targetTabId: tab.entityId }
        if (isTerminalLeafMoveRequest(move)) {
          const { from, to } = terminalLeafMovePaneKeys(move)
          if (!ptyId) {
            // The follower may quit between the topology and binding frames.
            preparePaneDraftMove(from, worktreeId, source.ptyId, {
              awaitingHost: tab.executionHostId
            })
            pendingPaneDraftRecoveries().set(from, {
              worktreeId,
              ptyId: source.ptyId,
              executionHostId: tab.executionHostId,
              awaitingBinding: true
            })
            continue
          }
          after.transferAgentPaneAuthority({ fromPaneKey: from, toPaneKey: to, ptyId })
          moveNativeChatPaneDraft(move, tab.executionHostId)
        }
      }
    }
  }
}
