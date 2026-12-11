import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { ReverseIndexedMap } from '../../../../shared/collections/reverse-indexed-map'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { runtimeLeafKey } from '../records/runtime-leaf-record-projection'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import type { TerminalHandleRecord, PtyIncarnationHandleRecord } from './terminal-handle-records'
import type { TerminalPaneCandidates } from './terminal-pane-candidates'
import type { OrderedTerminalCandidates } from './ordered-terminal-candidates'
import type { TerminalHandleTouches } from './terminal-handle-touches'
import {
  buildPatchedLeaves,
  buildReplacedLeaves,
  clearLeafRecordsMap,
  removeLeafFromRecords,
  type CanonicalLeafEntry,
  type WorkspaceLeafOrderScope
} from './leaf-record-patch'
import { WorkspacePartitionedMap } from './workspace-partitioned-map'

type MutableLeaf = { -readonly [K in keyof RuntimeLeafRecord]: RuntimeLeafRecord[K] }

type LeafIdentityContext = {
  ptys: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  handles: ReadonlyMap<string, TerminalHandleRecord>
  reverse: ReadonlyMap<string, string>
  reverseCandidates: OrderedTerminalCandidates
  incarnations: ReadonlyMap<string, PtyIncarnationHandleRecord>
  paneCandidates: TerminalPaneCandidates
  handleTouches: TerminalHandleTouches
  changed: (binding?: boolean) => void
  structureChanged: () => void
}

/** Owns leaf bindings and the stopped PTY archives their processless panes can protect. */
export class TerminalLeafIdentity {
  private leafRecords: ReadonlyMap<string, MutableLeaf> = ORCA_LAYOUT_OWNER_IS_MAIN
    ? WorkspacePartitionedMap.empty<MutableLeaf>()
    : new Map<string, MutableLeaf>()
  private readonly leafBindings = new Map<string, string>()
  private readonly ownedLeaves = new WeakMap<RuntimeLeafRecord, MutableLeaf>()
  readonly bindings: ReadonlyMap<string, string> = this.leafBindings
  private readonly processlessLeafHandles = new ReverseIndexedMap<string, string, string>((id) => [
    id
  ])
  private readonly processlessLeafPtys = new ReverseIndexedMap<string, string, string>((id) => [id])
  private readonly dirtySleptPtyIds = new Set<string>()
  private readonly sleptPtyIds = new Set<string>()

  constructor(private readonly context: LeafIdentityContext) {}

  get records(): ReadonlyMap<string, RuntimeLeafRecord> {
    return this.leafRecords
  }

  getSleptPtyIds = (): ReadonlySet<string> => {
    for (const id of this.dirtySleptPtyIds) {
      const leafKeys = this.processlessLeafPtys.keysFor(id)
      const pty = this.context.ptys.get(id)
      if (pty && leafKeys.size > 0 && this.hasSleptLeaf(pty, leafKeys)) {
        this.sleptPtyIds.add(id)
      } else {
        this.sleptPtyIds.delete(id)
      }
    }
    this.dirtySleptPtyIds.clear()
    return this.sleptPtyIds
  }

  // A processless binding protects the archive only if the stopped PTY could still name that leaf.
  private hasSleptLeaf(pty: RuntimePtyWorktreeRecord, leafKeys: ReadonlySet<string>): boolean {
    const pane = pty.paneKey ? parsePaneKey(pty.paneKey) : null
    const handle = this.context.reverse.get(pty.ptyId)
    const record = handle ? this.context.handles.get(handle) : undefined
    const incarnationLeaf = this.context.incarnations.get(pty.ptyId)?.leafKey
    if (
      (pane && leafKeys.has(runtimeLeafKey(pane.tabId, pane.leafId))) ||
      (record && leafKeys.has(runtimeLeafKey(record.tabId, record.leafId))) ||
      (incarnationLeaf && leafKeys.has(incarnationLeaf))
    ) {
      return true
    }
    if (pane) {
      for (const key of leafKeys) {
        if (this.leafRecords.get(key)?.leafId === pane.leafId) {
          return true
        }
      }
    }
    return false
  }

  dirtySleptPty(id: string | undefined): void {
    if (
      id !== undefined &&
      this.processlessLeafPtys.keysFor(id).size &&
      this.context.ptys.has(id)
    ) {
      this.dirtySleptPtyIds.add(id)
    }
  }

  dirtyAllSleptPtys(): void {
    for (const id of this.processlessLeafPtys.values()) {
      this.dirtySleptPty(id)
    }
  }

  onPtyRemoved(id: string): void {
    this.dirtySleptPtyIds.delete(id)
    this.sleptPtyIds.delete(id)
  }

  private setProcesslessLeafPty(key: string, id: string | null | undefined): void {
    const previous = this.processlessLeafPtys.get(key)
    if (previous === (id ?? undefined)) {
      return
    }
    if (previous !== undefined) {
      this.processlessLeafPtys.delete(key)
      if (this.processlessLeafPtys.keysFor(previous).size) {
        this.dirtySleptPty(previous)
      } else {
        this.onPtyRemoved(previous)
      }
    }
    if (id != null) {
      this.processlessLeafPtys.set(key, id)
      this.dirtySleptPty(id)
    }
  }

  private setProcesslessLeafHandle(key: string, handle: string | undefined): void {
    if (!handle) {
      this.processlessLeafHandles.delete(key)
    } else {
      this.processlessLeafHandles.set(key, handle)
    }
    this.setProcesslessLeafPty(key, handle ? this.context.handles.get(handle)?.ptyId : undefined)
  }

  dirtySleptPtysForHandle(handle: string): void {
    if (
      this.processlessLeafPtys.size > 0 &&
      this.context.reverseCandidates.first(handle) !== undefined
    ) {
      for (const id of this.context.reverseCandidates.matching([handle])) {
        this.dirtySleptPty(id)
      }
    }
  }

  replaceLeaves = (
    inputs: ReadonlyMap<string, RuntimeLeafRecord>,
    changedProcesslessLeaves?: readonly string[] | null
  ): void => {
    const replaced = buildReplacedLeaves(
      inputs,
      this.leafRecords,
      this.ownedLeaves,
      this.context.handleTouches.listening,
      this.context.paneCandidates.leaves
    )
    if (!replaced) {
      return
    }
    const previous = this.leafRecords
    this.context.handleTouches.leavesReplaced(previous, replaced.kept, inputs, this.leafBindings)
    this.leafRecords = replaced.next
    this.context.structureChanged()
    if (changedProcesslessLeaves === undefined) {
      recordLayoutFallback('window_graph.processless_leaves_full_scan')
      for (const key of this.processlessLeafHandles.keys()) {
        if (this.leafRecords.get(key)?.ptyId !== null) {
          this.setProcesslessLeafHandle(key, undefined)
        }
      }
      for (const [key, leaf] of this.leafRecords) {
        if (leaf.ptyId === null && previous.get(key) !== leaf) {
          this.refreshProcesslessLeaf(key)
        }
      }
    } else if (changedProcesslessLeaves) {
      for (const key of changedProcesslessLeaves) {
        this.refreshProcesslessLeaf(key)
      }
    }
    this.context.changed(false)
  }

  /** Copy-on-write leaf patch: swaps the leaves map so WeakMap indexes (LeafIdIndex) stay fresh and canonical order is preserved. */
  patchLeaves = (
    upserts: ReadonlyMap<string, RuntimeLeafRecord>,
    removedKeys: readonly string[],
    changedProcesslessLeaves?: readonly string[] | null,
    canonicalLeaves?: readonly CanonicalLeafEntry[] | (() => readonly CanonicalLeafEntry[]),
    workspaceScope?: WorkspaceLeafOrderScope
  ): boolean => {
    for (const key of removedKeys) {
      const previous = this.leafRecords.get(key)
      if (!previous) {
        continue
      }
      this.context.handleTouches.leafRemoved(previous, this.leafBindings.get(key))
      this.context.paneCandidates.leaves.delete(key)
      this.setProcesslessLeafHandle(key, undefined)
    }
    const next = buildPatchedLeaves(
      this.leafRecords,
      upserts,
      removedKeys,
      this.ownedLeaves,
      this.context.paneCandidates.leaves,
      canonicalLeaves,
      workspaceScope
    )
    if (next) {
      this.leafRecords = next
    }
    if (changedProcesslessLeaves) {
      for (const key of changedProcesslessLeaves) {
        this.refreshProcesslessLeaf(key)
      }
    }
    if (next) {
      this.context.structureChanged()
      this.context.changed(false)
    }
    return next !== null
  }

  private refreshProcesslessLeaf(key: string): void {
    const handle =
      this.leafRecords.get(key)?.ptyId === null ? this.leafBindings.get(key) : undefined
    this.setProcesslessLeafHandle(key, handle)
    this.dirtySleptPty(this.processlessLeafPtys.get(key))
  }

  updateLeafConnected = (record: RuntimeLeafRecord, connected: boolean): void => {
    const owned = this.ownedLeaves.get(record)
    if (owned && owned.connected !== connected) {
      owned.connected = connected
      this.context.changed()
    }
  }

  removeLeaf = (key: string): boolean => {
    this.context.handleTouches.leafRemoved(this.leafRecords.get(key), this.leafBindings.get(key))
    this.context.paneCandidates.leaves.delete(key)
    this.setProcesslessLeafHandle(key, undefined)
    const { next, removed } = removeLeafFromRecords(this.leafRecords, key)
    this.leafRecords = next
    if (removed) {
      this.context.changed()
      this.context.structureChanged()
    }
    return removed
  }
  clearLeaves = (): void => {
    const hadAny = this.leafRecords.size > 0
    this.context.handleTouches.leavesCleared()
    this.context.paneCandidates.leaves.clear()
    this.processlessLeafHandles.clear()
    this.clearSleptPtys()
    this.leafRecords = clearLeafRecordsMap(this.leafRecords)
    if (hadAny) {
      this.context.changed()
      this.context.handleTouches.touch(null)
      this.context.structureChanged()
    }
  }

  bindLeaf = (key: string, handle: string): void => {
    if (this.leafRecords.get(key)?.ptyId === null && this.leafBindings.get(key) !== handle) {
      this.setProcesslessLeafHandle(key, handle)
    }
    this.bind(this.leafBindings, key, handle)
  }
  unbindLeaf = (key: string): boolean => {
    this.context.handleTouches.touch(this.leafBindings.get(key))
    this.setProcesslessLeafHandle(key, undefined)
    const removed = this.leafBindings.delete(key)
    if (removed) {
      this.context.changed()
    }
    return removed
  }
  clearLeafBindings = (): void => {
    this.processlessLeafHandles.clear()
    this.clearSleptPtys()
    if (this.leafBindings.size > 0) {
      this.leafBindings.clear()
      this.context.changed()
      this.context.handleTouches.touch(null)
    }
  }

  onHandlePtyChanged(handle: string, ptyId: string | null): void {
    for (const key of this.processlessLeafHandles.keysFor(handle)) {
      this.setProcesslessLeafPty(key, ptyId)
    }
  }

  clearSleptPtys(): void {
    this.processlessLeafPtys.clear()
    this.dirtySleptPtyIds.clear()
    this.sleptPtyIds.clear()
  }

  private bind(map: Map<string, string>, key: string, value: string): void {
    const previous = map.get(key)
    if (previous !== value) {
      map.set(key, value)
      this.context.changed()
      this.context.handleTouches.touch(previous)
      this.context.handleTouches.touch(value)
    }
  }
}
