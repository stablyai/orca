import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { WorkspaceLayoutLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { isPaneSleepRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  pairedRuntimeHostOfBinding,
  terminalHoldsPane,
  type MainTerminalSurfaces,
  type BoundTerminal
} from './terminal-surface-index'
// Read pane copies only in the window-owned branch; main-owned builds use layout alone. Delete these copies with the legacy branch (L80).

import { verifyLeavesBindingPty } from './terminal-surface-oracle'
export {
  paneOfPty,
  type PtyPane,
  type PtyPaneSource,
  type PtyPaneOf,
  type MainPaneOfPty
} from './pty-pane-of'

/** Main's surfaces → their panes by bound terminal, in leaf order; surfaces are replaced, never edited. */
const leavesByPtyOf = new WeakMap<
  MainTerminalSurfaces,
  ReadonlyMap<string, MainTerminalSurfaces['leaves']>
>()

/** The panes of the surfaces that bind the terminal, in leaf order. */
export function mainLeavesBindingPty(
  surfaces: MainTerminalSurfaces,
  ptyId: string
): MainTerminalSurfaces['leaves'] {
  let byPty = leavesByPtyOf.get(surfaces)
  if (!byPty) {
    const index = new Map<string, MainTerminalSurfaces['leaves']>()
    for (const leaf of surfaces.leaves) {
      if (leaf.ptyId) {
        const bucket = index.get(leaf.ptyId)
        if (bucket) {
          bucket.push(leaf)
        } else {
          index.set(leaf.ptyId, [leaf])
        }
      }
    }
    byPty = index
    leavesByPtyOf.set(surfaces, byPty)
  }
  const leaves = byPty.get(ptyId) ?? []
  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyLeavesBindingPty(surfaces, ptyId, leaves)
  }
  return leaves
}

export function captureMainTerminalPaneLookup(
  surfaces: MainTerminalSurfaces,
  registered: (ptyId: string) => BoundTerminal | null
): (ptyId: string) => { worktreeId: string; tabId: string; leafId: string } | null {
  const terminals = new Map<string, BoundTerminal | null>()
  for (const leaf of surfaces.leaves) {
    if (leaf.ptyId && !terminals.has(leaf.ptyId)) {
      const terminal = registered(leaf.ptyId)
      terminals.set(
        leaf.ptyId,
        terminal ? { worktreeId: terminal.worktreeId, incarnationId: terminal.incarnationId } : null
      )
    }
  }
  return (ptyId) => findMainPaneForPty(surfaces, ptyId, terminals.get(ptyId) ?? null)
}

/** The pane main's surfaces bind the terminal to; null when none holds it. */
export function findMainPaneForPty(
  surfaces: MainTerminalSurfaces,
  ptyId: string,
  terminal: BoundTerminal | null
): { worktreeId: string; tabId: string; leafId: string } | null {
  return findMainTerminalPane(
    ptyId,
    mainLeavesBindingPty(surfaces, ptyId),
    surfaces.paneFacts,
    terminal
  )
}

export function findMainTerminalPane(
  ptyId: string,
  leaves: MainTerminalSurfaces['leaves'],
  facts: MainTerminalSurfaces['paneFacts'],
  terminal: BoundTerminal | null
): { worktreeId: string; tabId: string; leafId: string } | null {
  const pane = leaves.find(
    (leaf) =>
      leaf.ptyId === ptyId &&
      (pairedRuntimeHostOfBinding(ptyId) !== null ||
        terminalHoldsPane(terminal, leaf, facts.get(`${leaf.tabId}::${leaf.leafId}`)))
  )
  return pane ? { worktreeId: pane.worktreeId, tabId: pane.tabId, leafId: pane.leafId } : null
}

/** Raw invalidation inputs only; main's loader and pane qualifier still select every binding. */
export function mainTerminalSourceInputs(
  session: WorkspaceSessionState | null | undefined,
  context: WorkspaceLayoutLoadContext
) {
  if (!session) {
    return null
  }
  return structuredClone({
    tabs: Object.entries(session.tabsByWorktree ?? {}).map(([key, rows]) => [
      key,
      rows.map((row) => [row.id, row.worktreeId, row.ptyId, row.sortOrder, row.createdAt])
    ]),
    tabBar: Object.entries(session.unifiedTabs ?? {}).map(([key, rows]) => [
      key,
      rows.map((row) => [
        row.id,
        row.contentType,
        row.entityId,
        row.groupId,
        row.sortOrder,
        row.createdAt
      ])
    ]),
    groups: Object.entries(session.tabGroups ?? {}).map(([key, groups]) => [
      key,
      groups.map((group) => [group.id, group.tabOrder])
    ]),
    groupLayouts: session.tabGroupLayouts,
    layouts: Object.entries(session.terminalLayoutsByTabId ?? {}).map(([id, layout]) => [
      id,
      collectLayoutLeafIdsInOrder(layout.root),
      layout.ptyIdsByLeafId,
      collectLayoutLeafIdsInOrder(layout.root).map((leaf) => [
        leaf,
        context.ptyGenerationOf?.(leaf)
      ])
    ]),
    incarnations: session.terminalPtyIncarnationsByPaneKey,
    sleeping: Object.entries(session.sleepingAgentSessionsByPaneKey ?? {}).map(([key, record]) => [
      key,
      isPaneSleepRecord(record)
    ]),
    retired: session.terminalSurfaceTombstonesByPaneKey,
    closedTabs: session.closedTerminalTabTombstonesByTabId,
    closedPanes: session.closedTerminalPanesByPaneKey
  })
}
