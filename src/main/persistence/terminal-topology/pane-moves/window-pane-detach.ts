// Validate every holder before any partition writes a renderer-requested detach.

import { randomUUID } from 'node:crypto'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import {
  collectLayoutLeafIdsInOrder,
  layoutContainsLeafId
} from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { findTerminal } from '../../../../shared/workspace-layout/commands/workspace-layout-command-steps'
import type {
  CommandOf,
  LayoutRefusalCode,
  WindowPaneDetach
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { loadPaneCommandLayout } from '../pane-admission/pane-admission-slice-load'
import { leafHeldByOtherTab } from './terminal-leaf-move'
import {
  isTerminalOwnerPartition,
  type TerminalSessionPartition
} from '../pane-ownership/terminal-topology-membership'

export type WindowPaneDetachCommand = CommandOf<'movePaneToNewTab'> & {
  windowDetach: WindowPaneDetach
}

export type ResolvedWindowPaneDetach =
  | {
      /** Share one new tab ID and terminal across all holders. */
      command: WindowPaneDetachCommand & { windowDetach: { tabId: string } }
      /** Source terminal entity ID before detach changes the tab key. */
      sourceEntityId: string
    }
  | { code: LayoutRefusalCode }
  | null

export function resolveWindowPaneDetach(
  partitions: readonly TerminalSessionPartition[],
  holderIds: readonly WorkspaceSessionPartitionId[],
  command: WindowPaneDetachCommand
): ResolvedWindowPaneDetach {
  const { leafId } = command
  const holders = partitions.flatMap(({ hostId, session }) => {
    if (!holderIds.includes(hostId)) {
      return []
    }
    const loadedResult = ORCA_LAYOUT_OWNER_IS_MAIN
      ? loadPaneCommandLayout(hostId, session, {
          workspace: command.workspace,
          tabIds: [command.tabId, command.windowDetach.tabId],
          leafIds: [leafId]
        })
      : {
          loaded: loadWorkspaceLayoutWithoutReport(hostId, session, nameBasedLoadContext()),
          slice: undefined
        }
    if (!loadedResult.slice) {
      recordLayoutFallback('window_pane_detach.whole_partition_load')
    }
    const workspace = loadedResult.loaded.layout.workspaces[command.workspace]
    const tab = workspace && findTerminal(workspace, command.tabId)
    return tab && layoutContainsLeafId(tab.panes.root, leafId)
      ? [
          {
            hostId,
            entityId: tab.entityId,
            ptyId: workspace.leaves?.[leafId]?.ptyId,
            panes: collectLayoutLeafIdsInOrder(tab.panes.root).length
          }
        ]
      : []
  })
  if (holders.length === 0) {
    return null
  }
  const sourceEntityId = holders[0]!.entityId
  if (
    partitions.some(
      ({ hostId, session }) =>
        isTerminalOwnerPartition(hostId) && leafHeldByOtherTab(session, sourceEntityId, leafId)
    )
  ) {
    return { code: 'pane_in_other_tab' }
  }
  const home = holders.find((holder) => holder.hostId === holderIds[0])
  // Main owns all shown panes; home determines last-pane status while stray copies move too.
  if (ORCA_LAYOUT_OWNER_IS_MAIN && home && home.panes < 2) {
    return { code: 'last_pane' }
  }
  const bound = new Set(holders.flatMap(({ ptyId }) => (ptyId ? [ptyId] : [])))
  // Main's home binding wins when SSH respawn leaves different IDs in duplicate holders.
  const ptyId = ORCA_LAYOUT_OWNER_IS_MAIN
    ? bound.size === 1
      ? [...bound][0]!
      : (home?.ptyId ?? null)
    : (command.windowDetach.ptyId ?? (bound.size === 1 ? [...bound][0]! : null))
  if (bound.size > 0 && !(ptyId && bound.has(ptyId))) {
    return { code: 'pty_mismatch' }
  }
  return {
    command: {
      ...command,
      windowDetach: {
        ...command.windowDetach,
        ptyId,
        tabId: command.windowDetach.tabId ?? randomUUID()
      }
    },
    sourceEntityId
  }
}
