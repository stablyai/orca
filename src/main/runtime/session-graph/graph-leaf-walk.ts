import type { RuntimeSyncedLeaf } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import type { GraphLeafTerminals } from './graph-leaf-terminals'
import type { IncomingWindowGraph } from './incoming-window-graph'
import type { InstalledWindowGraph } from './installed-window-graph'
import type { WindowGraphDeps } from './window-graph-contract'
import { createLazyIncomingPtyIds, resolveIncomingLeafPty } from './window-graph-stale-leaves'

/** Panes whose agent status must follow the terminal the window now shows in them. */
export type StatusBindings = {
  rendererBindings: Map<string, string | null>
  boundStatusWorktrees: Set<string>
}

export type LeafWalkInput = {
  incoming: IncomingWindowGraph
  leaves: readonly RuntimeSyncedLeaf[]
  changedMobileWorktrees: ReadonlySet<string>
  statusBindings: StatusBindings
  /** Orders this graph's pane titles against those read from output. */
  syncedAt: number
}

/** One pass over the panes a graph names, building the record of each. */
export class GraphLeafWalk {
  readonly leaves = new Map<string, RuntimeLeafRecord>()
  readonly ptyIds = new Set<string>()
  /** A reload briefly publishes panes without their PTYs; live CLI handles must survive it. */
  readonly isReload: boolean
  /** How many of the panes the records already held are still named. */
  keptLeafCount = 0

  /** Main merged its own panes in, and hands over the same leaf object while a pane is unchanged. */
  private readonly composedByMain: boolean
  private readonly incomingPtyIds: () => ReadonlySet<string>
  private isOwnedByMain: (worktreeId: string) => boolean

  constructor(
    private readonly deps: Pick<WindowGraphDeps, 'window' | 'records' | 'tabs'>,
    private readonly installed: InstalledWindowGraph,
    private readonly leafTerminals: GraphLeafTerminals,
    private readonly input: LeafWalkInput
  ) {
    this.composedByMain = input.incoming.graph !== input.incoming.rendererGraph
    this.isReload = deps.window.graphStatus === 'reloading'
    this.incomingPtyIds = createLazyIncomingPtyIds(input.leaves)
    this.isOwnedByMain = deps.tabs.captureMainOwnership()
  }

  run(): void {
    for (const leaf of this.input.leaves) {
      this.visit(leaf)
    }
  }

  private visit(leaf: RuntimeSyncedLeaf): void {
    const { window, records, tabs } = this.deps
    const { leafRecords } = this.installed
    this.leafTerminals.noteParked(leaf)
    const leafKey = leafRecords.keyOf(leaf, this.leafKeyOf)
    const existing = records.leaves.get(leafKey)
    this.noteStatusBinding(leaf, existing)

    const shown = this.resolveShownPty(leaf, existing)
    const existingPty = shown.ptyId ? records.ptysById.get(shown.ptyId) : undefined
    const next = leafRecords.record(leafKey, {
      ...shown,
      leaf,
      existing,
      existingPty,
      writable: window.graphStatus === 'ready' && shown.connected,
      graphSyncedAt: this.input.syncedAt
    })
    this.keep(leafKey, leaf, next, existing)

    // A pane main owns does not prove its terminal is connected.
    if (leaf.ptyId && shown.connected && !this.isOwnedByMain(leaf.worktreeId)) {
      const { mainOwnership } = this.input.incoming
      this.leafTerminals.recordShown(leaf, leaf.ptyId, existing, existingPty, mainOwnership)
      this.isOwnedByMain = tabs.captureMainOwnership()
    }
    const { ptyId, ptyGeneration } = shown
    if (existing && (existing.ptyId !== ptyId || existing.ptyGeneration !== ptyGeneration)) {
      const previousPtyId = existing.ptyId
      this.leafTerminals.releaseReplacedHandle(leafKey, next, previousPtyId, ptyId, ptyGeneration)
    }
  }

  /** Status rows are keyed by UUID leaf ids; older or mirrored leaves can't carry one. */
  private noteStatusBinding(
    leaf: RuntimeSyncedLeaf,
    existing: RuntimeLeafRecord | undefined
  ): void {
    if (
      !this.composedByMain &&
      isTerminalLeafId(leaf.leafId) &&
      (this.input.changedMobileWorktrees.has(leaf.worktreeId) || existing?.ptyId !== leaf.ptyId)
    ) {
      const { rendererBindings, boundStatusWorktrees } = this.input.statusBindings
      rendererBindings.set(makePaneKey(leaf.tabId, leaf.leafId), leaf.ptyId)
      boundStatusWorktrees.add(leaf.worktreeId)
    }
  }

  private resolveShownPty(leaf: RuntimeSyncedLeaf, existing: RuntimeLeafRecord | undefined) {
    if (
      existing &&
      this.composedByMain &&
      this.installed.leafRecords.isUnchangedUnbound(existing, leaf)
    ) {
      return { ptyId: null, ptyGeneration: existing.ptyGeneration, connected: false }
    }
    const resolved = resolveIncomingLeafPty(leaf, existing, this.isReload, (ptyId) =>
      this.leafTerminals.isRemountingLivePty(ptyId, this.incomingPtyIds())
    )
    // Retained history stays addressable even when its terminal does not run.
    const connected = this.leafTerminals.isConnected(
      resolved.ptyId,
      this.isOwnedByMain(leaf.worktreeId)
    )
    return { ...resolved, connected }
  }

  private keep(
    leafKey: string,
    leaf: RuntimeSyncedLeaf,
    record: RuntimeLeafRecord,
    existing: RuntimeLeafRecord | undefined
  ): void {
    if (existing !== undefined && !this.leaves.has(leafKey)) {
      this.keptLeafCount += 1
    }
    this.leaves.set(leafKey, record)
    if (!record.ptyId) {
      return
    }
    this.ptyIds.add(record.ptyId)
    if (leaf.ptyId === null) {
      this.installed.provisionalRetainedLeafKeys.add(leafKey)
    }
  }

  private readonly leafKeyOf = (tabId: string, leafId: string): string =>
    this.deps.records.getLeafKey(tabId, leafId)
}
