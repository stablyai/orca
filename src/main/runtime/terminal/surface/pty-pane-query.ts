import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { WorkspaceLayoutLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { isPaneSleepRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  terminalHoldsPane,
  type MainTerminalSurfaces,
  type BoundTerminal
} from './terminal-surface-index'
import { pairedRuntimeHostOfBinding } from './terminal-surface-routing'
// Read pane copies only in the window-owned branch; main-owned builds use layout alone. Delete these copies with the legacy branch (L80).

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  isTerminalLeafId,
  makePaneKey,
  parsePaneKey
} from '../../../../shared/workspace-layout/stable-pane-id'
import { isValidTerminalTabId } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { assembledBoundLeavesOf } from './terminal-surface-assembled'
import { verifyLeavesBindingPty, verifyMainPtysForPane } from './terminal-surface-oracle'

export type PtyPane = {
  tabId: string | null
  paneKey: string | null
  /** The graph sequence the pane is good as of; see pty-recorded-surface-topology.ts. */
  recordedAtGraphSequence: number
}

export type PtyPaneSource = Pick<
  RuntimePtyWorktreeRecord,
  'ptyId' | 'tabId' | 'paneKey' | 'surfaceRecordedAtGraphSequence'
>

/** How a helper outside the runtime asks for a terminal's pane: the runtime's `paneOfPty`. */
export type PtyPaneOf = (pty: PtyPaneSource) => PtyPane

/** The pane main's layout binds a terminal to; null when no pane main owns holds it. */
export type MainPaneOfPty = (ptyId: string) => { tabId: string; leafId: string } | null

const NO_PANE: PtyPane = Object.freeze({ tabId: null, paneKey: null, recordedAtGraphSequence: 0 })

/** The tab and pane that hold a terminal; null fields when none does or there is no record. */
export function paneOfPty(
  pty: PtyPaneSource | null | undefined,
  mainPaneOf: MainPaneOfPty
): PtyPane {
  if (!pty) {
    return NO_PANE
  }
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    const pane = mainPaneOf(pty.ptyId)
    if (!pane) {
      return NO_PANE
    }
    // Main's binding is current by definition, so no graph statement outranks it.
    return {
      tabId: pane.tabId,
      paneKey:
        isValidTerminalTabId(pane.tabId) && isTerminalLeafId(pane.leafId)
          ? makePaneKey(pane.tabId, pane.leafId)
          : null,
      recordedAtGraphSequence: Number.POSITIVE_INFINITY
    }
  }
  return {
    tabId: pty.tabId ?? null,
    paneKey: pty.paneKey ?? null,
    recordedAtGraphSequence: pty.surfaceRecordedAtGraphSequence ?? 0
  }
}

/** Main's surfaces → their panes with a non-null bound terminal, in leaf order; surfaces are replaced, never edited. */
const boundLeavesOf = new WeakMap<MainTerminalSurfaces, MainTerminalSurfaces['leaves']>()

/** Only the panes in `surfaces` that bind a non-null terminal, in leaf order. */
export function mainBoundLeaves(
  surfaces: MainTerminalSurfaces
): readonly MainTerminalSurfaces['leaves'][number][] {
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    const assembled = assembledBoundLeavesOf(surfaces)
    if (assembled !== undefined) {
      return assembled
    }
  }
  let bound = boundLeavesOf.get(surfaces)
  if (!bound) {
    bound = surfaces.leaves.filter((leaf) => leaf.ptyId !== null)
    boundLeavesOf.set(surfaces, bound)
  }
  return bound
}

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
    for (const leaf of mainBoundLeaves(surfaces)) {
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

/** Main's surfaces → bound PTY ids by stable leafId; surfaces are replaced, never edited. */
const ptysByLeafIdOf = new WeakMap<MainTerminalSurfaces, ReadonlyMap<string, readonly string[]>>()

/** PTY ids bound to panes matching `paneKey`'s stable leafId in main's surfaces. */
export function mainPtysForPane(
  surfaces: MainTerminalSurfaces,
  paneKey: string
): readonly string[] {
  const parsed = parsePaneKey(paneKey)
  if (!parsed) {
    return []
  }
  let byLeafId = ptysByLeafIdOf.get(surfaces)
  if (!byLeafId) {
    const index = new Map<string, string[]>()
    for (const leaf of mainBoundLeaves(surfaces)) {
      if (!leaf.ptyId) {
        continue
      }
      const bucket = index.get(leaf.leafId)
      if (bucket) {
        if (!bucket.includes(leaf.ptyId)) {
          bucket.push(leaf.ptyId)
        }
      } else {
        index.set(leaf.leafId, [leaf.ptyId])
      }
    }
    byLeafId = index
    ptysByLeafIdOf.set(surfaces, byLeafId)
  }
  const ptys = byLeafId.get(parsed.leafId) ?? []
  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyMainPtysForPane(surfaces, parsed.leafId, ptys)
  }
  return ptys
}

export function captureMainTerminalPaneLookup(
  surfaces: MainTerminalSurfaces,
  registered: (ptyId: string) => BoundTerminal | null
): (ptyId: string) => { worktreeId: string; tabId: string; leafId: string } | null {
  const terminals = new Map<string, BoundTerminal | null>()
  return (ptyId) => {
    let terminal = terminals.get(ptyId)
    if (terminal === undefined && !terminals.has(ptyId)) {
      const found = registered(ptyId)
      terminal = found ? { worktreeId: found.worktreeId, incarnationId: found.incarnationId } : null
      terminals.set(ptyId, terminal)
    }
    return findMainPaneForPty(surfaces, ptyId, terminal ?? null)
  }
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
