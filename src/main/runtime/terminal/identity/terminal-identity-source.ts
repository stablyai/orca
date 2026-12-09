import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import {
  sameTerminalHandleRecord,
  type TerminalHandleRecord,
  type PtyIncarnationHandleRecord
} from './terminal-handle-records'

import { OrderedTerminalCandidates } from './ordered-terminal-candidates'
import { TerminalIncarnationBindings } from './terminal-incarnation-bindings'
import { TerminalPaneCandidates } from './terminal-pane-candidates'
import { TerminalHandleTouches } from './terminal-handle-touches'
import { retireReplacedLaunch } from '../launch/launch-evidence'
import { TerminalTabIdentity } from './synced-tab-equality'
import { TerminalLeafIdentity } from './terminal-leaf-identity'

type Mutable<T> = { -readonly [K in keyof T]: T[K] }
/** Canonical terminal facts; semantic operations retain selection, callbacks and failure policy. */
export class TerminalIdentitySource {
  private readonly ptyRecords = new Map<string, Mutable<RuntimePtyWorktreeRecord>>()
  private readonly handleRecords = new Map<string, TerminalHandleRecord>()
  private readonly ptyBindings = new Map<string, string>()
  private readonly reverseCandidates = new OrderedTerminalCandidates()
  private readonly incarnationSource = new TerminalIncarnationBindings((id) => {
    if (id === null) {
      this.leafIdentity.dirtyAllSleptPtys()
    } else {
      this.leafIdentity.dirtySleptPty(id)
    }
    this.changed(true, id)
  })
  readonly paneCandidates = new TerminalPaneCandidates()
  private readonly syntheticHandles = new Set<string>()
  // Weak ownership links preserve detached canonical records without retaining their lifetime.
  private readonly ownedPtys = new WeakMap<object, Mutable<RuntimePtyWorktreeRecord>>()
  private sequence = 0
  private epoch = 0
  private _revision = 0
  private _graphStructureVersion = 0
  /** Follows `revision`, minus graph restatements and surface re-stamps that move no terminal's identity. */
  bindingRevision = 0

  readonly handleTouches = new TerminalHandleTouches()
  private readonly bumpStructureVersion = (): void => {
    this._graphStructureVersion += 1
  }
  private readonly tabIdentity = new TerminalTabIdentity(
    (binding) => this.changed(binding),
    this.bumpStructureVersion,
    () => this.handleTouches.touch(null)
  )
  private readonly leafIdentity = new TerminalLeafIdentity({
    ptys: this.ptyRecords,
    handles: this.handleRecords,
    reverse: this.ptyBindings,
    reverseCandidates: this.reverseCandidates,
    incarnations: this.incarnationSource.records,
    paneCandidates: this.paneCandidates,
    handleTouches: this.handleTouches,
    changed: (binding) => this.changed(binding),
    structureChanged: this.bumpStructureVersion
  })
  constructor(private readonly retire: () => void) {}

  readonly ptys: ReadonlyMap<string, RuntimePtyWorktreeRecord> = this.ptyRecords
  get leaves() {
    return this.leafIdentity.records
  }
  get tabs() {
    return this.tabIdentity.records
  }
  readonly handles: ReadonlyMap<string, TerminalHandleRecord> = this.handleRecords
  readonly reverse: ReadonlyMap<string, string> = this.ptyBindings
  readonly leafHandles = this.leafIdentity.bindings
  readonly incarnations: ReadonlyMap<string, PtyIncarnationHandleRecord> =
    this.incarnationSource.records
  readonly synthetic: ReadonlySet<string> = this.syntheticHandles
  get graphSequence(): number {
    return this.sequence
  }
  get rendererGraphEpoch(): number {
    return this.epoch
  }
  get revision(): number {
    return this._revision
  }
  /** Monotonic counter bumped only when tabs or leaves are replaced, patched, removed, or cleared. */
  get graphStructureVersion(): number {
    return this._graphStructureVersion
  }

  private changed(binding = true, touchedPtyId?: string | null): void {
    this._revision += 1
    this.bindingRevision += binding ? 1 : 0
    this.handleTouches.touchPty(touchedPtyId)
    try {
      this.retire()
    } catch {
      /* Bookkeeping must not refuse a terminal action. */
    }
  }

  createPty(input: RuntimePtyWorktreeRecord): RuntimePtyWorktreeRecord {
    const record = { ...input }
    this.ownedPtys.set(record, record)
    this.ptyRecords.set(record.ptyId, record)
    this.paneCandidates.setPty(record)
    this.leafIdentity.dirtySleptPty(record.ptyId)
    this.changed(true, record.ptyId)
    return record
  }

  /** `inferredFromCwd` marks a guess that must never drive a worktree-scoped stop (#36716). */
  setPtyWorktree(record: RuntimePtyWorktreeRecord, worktreeId: string, inferredFromCwd: boolean) {
    this.setPtyField(record, 'worktreeId', worktreeId)
    this.setPtyField(record, 'worktreeInferredFromCwd', inferredFromCwd || undefined)
  }

  /** A binding (pane, layout) confirms the recorded worktree, so a cwd guess no longer guards it. */
  confirmPtyWorktree(record: Pick<RuntimePtyWorktreeRecord, 'ptyId'>): void {
    const owned = this.ownedPtys.get(record)
    if (owned?.worktreeInferredFromCwd) {
      delete owned.worktreeInferredFromCwd
      this.changed()
    }
  }

  setPtyIncarnationId(record: RuntimePtyWorktreeRecord, value: string | null): void {
    retireReplacedLaunch(record, value)
    this.setPtyField(record, 'incarnationId', value)
  }

  setPtyLaunchIdentity(
    record: RuntimePtyWorktreeRecord,
    launchToken: string | null,
    launchIncarnationId: string | null
  ): void {
    const owned = this.ownedPtys.get(record)
    const target = owned ?? record
    if (target.launchToken !== launchToken || target.launchIncarnationId !== launchIncarnationId) {
      target.launchToken = launchToken
      target.launchIncarnationId = launchIncarnationId
      if (owned) {
        this.changed()
      }
    }
  }

  setPtyConnectionId = (record: RuntimePtyWorktreeRecord, value: string | null): void =>
    this.setPtyField(record, 'connectionId', value)
  setPtyConnected(record: RuntimePtyWorktreeRecord, value: boolean): void {
    this.setPtyField(record, 'connected', value, record.ptyId)
    this.handleTouches.touch(this.ptyBindings.get(record.ptyId))
  }
  setPtyTabId = (record: RuntimePtyWorktreeRecord, value: string | null | undefined): void =>
    this.setPtyField(record, 'tabId', value)
  setPtyIsWsl = (record: RuntimePtyWorktreeRecord, value: boolean | null): void =>
    this.setPtyField(record, 'isWsl', value)
  setPtyWslDistro = (record: RuntimePtyWorktreeRecord, value: string | null): void =>
    this.setPtyField(record, 'wslDistro', value)

  setRecordedSurface(
    record: Pick<
      RuntimePtyWorktreeRecord,
      'ptyId' | 'paneKey' | 'tabId' | 'surfaceRecordedAtGraphSequence'
    >,
    tabId: string | null | undefined,
    paneKey: string | null,
    standing: number | undefined
  ): void {
    const owned = this.ownedPtys.get(record)
    if (!owned) {
      return
    }
    const moved = (tabId !== undefined && owned.tabId !== tabId) || owned.paneKey !== paneKey
    const changed =
      moved || (standing !== undefined && owned.surfaceRecordedAtGraphSequence !== standing)
    if (tabId !== undefined) {
      owned.tabId = tabId
    }
    owned.paneKey = paneKey
    if (standing !== undefined) {
      owned.surfaceRecordedAtGraphSequence = standing
    }
    if (changed) {
      if (this.ptyRecords.get(owned.ptyId) === owned) {
        this.paneCandidates.setPty(owned)
        if (moved) {
          this.leafIdentity.dirtySleptPty(owned.ptyId)
        }
      }
      this.changed(moved)
    }
  }

  removePty(id: string): boolean {
    this.paneCandidates.removePty(id)
    this.leafIdentity.onPtyRemoved(id)
    return this.remove(this.ptyRecords, id, id)
  }

  replaceLeaves = this.leafIdentity.replaceLeaves
  patchLeaves = this.leafIdentity.patchLeaves
  updateLeafConnected = this.leafIdentity.updateLeafConnected
  removeLeaf = this.leafIdentity.removeLeaf
  clearLeaves = this.leafIdentity.clearLeaves
  bindLeaf = this.leafIdentity.bindLeaf
  unbindLeaf = this.leafIdentity.unbindLeaf
  clearLeafBindings = this.leafIdentity.clearLeafBindings
  getSleptPtyIds = this.leafIdentity.getSleptPtyIds

  replaceTabs = this.tabIdentity.replaceTabs
  patchTabs = this.tabIdentity.patchTabs
  removeTab = this.tabIdentity.removeTab
  clearTabs = this.tabIdentity.clearTabs

  setHandle(key: string, input: TerminalHandleRecord): void {
    const previous = this.handleRecords.get(key)
    const owned = { ...input }
    this.handleRecords.set(key, owned)
    if (previous?.ptyId !== owned.ptyId) {
      this.leafIdentity.onHandlePtyChanged(key, owned.ptyId)
    }
    if (!previous || previous.tabId !== owned.tabId || previous.leafId !== owned.leafId) {
      this.leafIdentity.dirtySleptPtysForHandle(key)
    }
    if (!previous || !sameTerminalHandleRecord(previous, owned)) {
      this.changed()
      this.handleTouches.touch(key)
      this.handleTouches.touchHandlePtys(previous?.ptyId, owned.ptyId)
    }
  }
  removeHandle(key: string): boolean {
    this.handleTouches.touch(key)
    this.leafIdentity.onHandlePtyChanged(key, null)
    this.leafIdentity.dirtySleptPtysForHandle(key)
    return this.remove(this.handleRecords, key, this.handleRecords.get(key)?.ptyId)
  }
  clearHandles(): void {
    this.leafIdentity.clearSleptPtys()
    this.clear(this.handleRecords, null)
  }

  bindPty(id: string, handle: string): void {
    this.reverseCandidates.set(id, handle)
    if (this.ptyBindings.get(id) !== handle) {
      this.leafIdentity.dirtySleptPty(id)
    }
    this.bind(this.ptyBindings, id, handle, id)
  }
  firstReversePtyId = (handle: string): string | undefined => this.reverseCandidates.first(handle)
  clearPtyBindings(): void {
    this.reverseCandidates.clear()
    this.leafIdentity.dirtyAllSleptPtys()
    this.clear(this.ptyBindings, null)
  }
  unbindPty(id: string): boolean {
    this.handleTouches.touch(this.ptyBindings.get(id))
    this.reverseCandidates.delete(id)
    this.leafIdentity.dirtySleptPty(id)
    return this.remove(this.ptyBindings, id, id)
  }
  setIncarnation = this.incarnationSource.setIncarnation.bind(this.incarnationSource)
  setIncarnationLeaf = this.incarnationSource.setIncarnationLeaf.bind(this.incarnationSource)
  setIncarnationProcess = this.incarnationSource.setIncarnationProcess.bind(this.incarnationSource)
  removeIncarnation = this.incarnationSource.removeIncarnation.bind(this.incarnationSource)
  clearIncarnations = this.incarnationSource.clearIncarnations.bind(this.incarnationSource)
  firstIncarnationPtyId = this.incarnationSource.firstIncarnationPtyId.bind(this.incarnationSource)

  addSynthetic(handle: string): void {
    if (!this.syntheticHandles.has(handle)) {
      this.syntheticHandles.add(handle)
      this.changed()
    }
  }
  removeSynthetic(handle: string): boolean {
    const removed = this.syntheticHandles.delete(handle)
    if (removed) {
      this.changed()
    }
    return removed
  }
  advanceGraphSequence(): void {
    this.sequence += 1
    this.changed(false)
  }
  advanceRendererEpoch(): void {
    this.epoch += 1
    this.changed(true, null)
  }

  private setPtyField<K extends keyof RuntimePtyWorktreeRecord>(
    record: RuntimePtyWorktreeRecord,
    key: K,
    value: RuntimePtyWorktreeRecord[K],
    touchedPtyId?: string | null
  ): void {
    const owned = this.ownedPtys.get(record)
    if (owned && owned[key] !== value) {
      owned[key] = value
      this.changed(true, touchedPtyId)
    }
  }

  private bind(map: Map<string, string>, key: string, value: string, ptyId?: string | null): void {
    const previous = map.get(key)
    if (previous !== value) {
      map.set(key, value)
      this.changed(true, ptyId)
      this.handleTouches.touch(previous)
      this.handleTouches.touch(value)
    }
  }
  private remove<T>(map: Map<string, T>, key: string, ptyId?: string | null): boolean {
    const removed = map.delete(key)
    if (removed) {
      this.changed(true, ptyId)
    }
    return removed
  }
  private clear<T>(map: Map<string, T>, ptyId?: string | null): void {
    if (map.size > 0) {
      map.clear()
      this.changed(true, ptyId)
      this.handleTouches.touch(null)
    }
  }
}
