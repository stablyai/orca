// Show server frame status=held in the existing newer-build banner. Reopen asks server main; desktop starts nothing and subsequent cleared/bound frames show recovery.

import type { NewerDaemonReopenResult } from '../../../../../shared/terminal/daemon/newer-daemon-hold'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { showServerHeldPanes } from '@/components/terminal-pane/session-restore/newer-daemon/newer-daemon-hold-state'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'

/** A held pane under the server's own ids. */
export type ServerHeldPane = { worktreeId: string; tabId: string; leafId: string }

// Why generous: the server stops its newer build's terminal service, then starts each pane.
const REOPEN_TIMEOUT_MS = 60_000

/** Each held terminal pane in the server's layouts, under the server's ids and this desktop's pane key. */
export function serverHeldPanes(
  workspaces: Iterable<string>,
  layoutFor: (key: string) => PublishedWorkspaceLayout | undefined
): { paneKey: string; pane: ServerHeldPane }[] {
  const held: { paneKey: string; pane: ServerHeldPane }[] = []
  for (const key of workspaces) {
    const layout = layoutFor(key)
    if (!layout) {
      continue
    }
    for (const tab of layout.tabs) {
      if (tab.kind !== 'terminal' || !tab.terminal) {
        continue
      }
      for (const pane of tab.terminal.panes ?? []) {
        if (pane.status === 'held' && isTerminalLeafId(pane.leafId)) {
          held.push({
            // The desktop names a server terminal tab by its terminal (server-layout-frame-ids.ts).
            paneKey: makePaneKey(toWebTerminalSurfaceTabId(tab.entityId), pane.leafId),
            pane: { worktreeId: layout.worktreeId, tabId: tab.entityId, leafId: pane.leafId }
          })
        }
      }
    }
  }
  return held
}

/** Shows exactly these held panes of the server's on the banner; none clears them. */
export function showServerLayoutHeldPanes(
  environmentId: string,
  held: readonly { paneKey: string; pane: ServerHeldPane }[]
): void {
  const panes = held.map(({ pane }) => pane)
  showServerHeldPanes(
    environmentId,
    held.map(({ paneKey }) => paneKey),
    () =>
      callRuntimeRpc<NewerDaemonReopenResult>(
        { kind: 'environment', environmentId },
        'layout.reopenHeldPanes',
        { panes },
        { timeoutMs: REOPEN_TIMEOUT_MS }
      ).then((result) => result.reopened === true)
  )
}
