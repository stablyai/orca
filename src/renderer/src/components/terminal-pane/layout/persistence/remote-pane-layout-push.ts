import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { terminalLayoutEqual } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-layout-equality'
import {
  mirrorRestoredLayoutPushGate,
  updateWebRuntimePaneLayout
} from '@/runtime/hosted-terminals/actions/web-runtime-pane-layout-update'
import {
  holdPendingPaneTitleRenamesForHost,
  requeuePendingPaneTitleRenames,
  takeUnsentPaneTitleRenames
} from '@/runtime/web-session-tabs-sync/naming/pending-pane-title-renames'
import '../terminal-layout-leaf-traversal'
import { collectLayoutLeafIdsInOrder } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'

type RemotePaneLayoutPush = { worktreeId: string; tabId: string; layout: TerminalLayoutSnapshot }

export type RemotePaneLayoutPusher = {
  push: (input: RemotePaneLayoutPush) => void
}

/** Push host-owned geometry only when changed; title-driven persists must not spend redundant remote round trips. */
export function createRemotePaneLayoutPusher(): RemotePaneLayoutPusher {
  let lastAttempt: {
    id: number
    worktreeId: string
    tabId: string
    snapshot: TerminalLayoutSnapshot
  } | null = null
  let nextAttemptId = 0
  const deferredByTab = new Map<string, RemotePaneLayoutPush>()
  const pusher: RemotePaneLayoutPusher = {
    push: (input) => {
      const { worktreeId, tabId, layout } = input
      // Only the latest layout waits; it and its unsent renames go out once the host answers, with no further edit.
      const key = `${worktreeId}\0${tabId}`
      const waiting = deferredByTab.has(key)
      const gate = waiting ? null : mirrorRestoredLayoutPushGate(worktreeId, tabId)
      if (waiting || gate) {
        deferredByTab.set(key, input)
        holdPendingPaneTitleRenamesForHost(collectLayoutLeafIdsInOrder(layout.root), true)
        void gate?.then((outcome) => {
          const latest = deferredByTab.get(key)
          deferredByTab.delete(key)
          if (!latest) {
            return
          }
          if (outcome === 'gone') {
            holdPendingPaneTitleRenamesForHost(
              collectLayoutLeafIdsInOrder(latest.layout.root),
              false
            )
            return
          }
          pusher.push(latest)
        })
        return
      }
      // Send explicit local renames even back to the last-pushed title; resending the full map is not rename intent.
      const renamedLeafIds = takeUnsentPaneTitleRenames(collectLayoutLeafIdsInOrder(layout.root))
      if (
        renamedLeafIds.length === 0 &&
        lastAttempt?.worktreeId === worktreeId &&
        lastAttempt.tabId === tabId &&
        terminalLayoutEqual(lastAttempt.snapshot, layout)
      ) {
        return
      }
      const attempt = { id: ++nextAttemptId, worktreeId, tabId, snapshot: layout }
      lastAttempt = attempt
      void updateWebRuntimePaneLayout({
        worktreeId,
        tabId,
        root: layout.root,
        expandedLeafId: layout.expandedLeafId,
        chatLeafId: layout.chatLeafId ?? null,
        ...(layout.titlesByLeafId ? { titlesByLeafId: layout.titlesByLeafId } : {}),
        ...(renamedLeafIds.length > 0 ? { renamedLeafIds } : {})
      }).then((updated) => {
        if (!updated) {
          requeuePendingPaneTitleRenames(renamedLeafIds)
        }
        // Why: a disconnected or timed-out push carried no information, so the next persist must retry it.
        if (!updated && lastAttempt?.id === attempt.id) {
          lastAttempt = null
        }
      })
    }
  }
  return pusher
}
