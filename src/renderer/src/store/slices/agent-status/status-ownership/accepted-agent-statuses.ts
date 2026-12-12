import { AgentStatusProjection } from '../projection/agent-status-projection'
import type { AgentStatusChange } from '../contracts/agent-status-contract'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { AcceptedAgentStatusSessionTabIndex } from './accepted-agent-status-session-tab-index'
import {
  createAcceptedAgentStatusInternalState,
  EMPTY_AGENT_STATUS_REFRESHES,
  initDraftInternalState,
  prepareAcceptedAgentStatusCommit,
  recordUnwrappedStatusHandle,
  UNWRAP_STATUS_HANDLE,
  unwrapAcceptedAgentStatuses,
  type AcceptedAgentStatusInternalState,
  type AcceptedAgentStatusOwnerHead
} from './accepted-agent-status-commit'

export type AgentStatusReplacement = readonly [string, AgentStatusEntry | null]

const EMPTY_PENDING_MAP = new Map<string, AgentStatusEntry | null>()
const EMPTY_CHANGES: AgentStatusChange[] = []
const EMPTY_TAB_CHANGES: ReadonlySet<string> = new Set()
const NOOP_COMMIT = (): void => {}

/** Live read handle; capture() is the explicit historical-snapshot boundary. Records are immutable. */
export class AcceptedAgentStatuses implements ReadonlyMap<string, AgentStatusEntry> {
  readonly [Symbol.toStringTag] = 'AcceptedAgentStatuses'
  // ES private slots keep internal state and finalization unreachable from caller Proxy traps or Object.freeze.
  readonly #rows: Map<string, AgentStatusEntry>
  readonly #sessionTabIndex: AcceptedAgentStatusSessionTabIndex
  readonly #ownerHead: AcceptedAgentStatusOwnerHead
  readonly #internal: AcceptedAgentStatusInternalState

  get titleRevision(): number {
    return this.#internal.titleRevision
  }
  /** Like titleRevision, but over every agent's session identity (the saved terminal names read it). */
  get sessionRevision(): number {
    return this.#internal.sessionRevision
  }
  get commitSeq(): number {
    return this.#internal.commitSeq
  }
  get refreshKeys(): readonly string[] {
    return this.#internal.refreshes
  }

  constructor(
    rows = new Map<string, AgentStatusEntry>(),
    readonly projection = new AgentStatusProjection(),
    sessionTabIndex = new AcceptedAgentStatusSessionTabIndex(),
    ownerHead = { titleRevision: 0, sessionRevision: 0, commitSeq: 0 }
  ) {
    this.#rows = rows
    this.#sessionTabIndex = sessionTabIndex
    this.#ownerHead = ownerHead
    this.#internal = createAcceptedAgentStatusInternalState(
      rows.size,
      sessionTabIndex.journal.cursor()
    )
  }
  [UNWRAP_STATUS_HANDLE](): void {
    void this.#internal
    recordUnwrappedStatusHandle(this)
  }
  static unwrap(value: AcceptedAgentStatuses): AcceptedAgentStatuses | null {
    return unwrapAcceptedAgentStatuses(value, AcceptedAgentStatuses.isRealInstance)
  }
  /** Returns true only for genuine, unproxied AcceptedAgentStatuses instances. */
  static isRealInstance(value: unknown): value is AcceptedAgentStatuses {
    return value !== null && typeof value === 'object' && #internal in value
  }
  static sameOwner(left: AcceptedAgentStatuses, right: AcceptedAgentStatuses): boolean {
    const ok = AcceptedAgentStatuses.isRealInstance
    return ok(left) && ok(right) && left.#rows === right.#rows
  }
  /** Trusted static freshness check reading #internal directly without caller method dispatch. */
  static captureTrustedFreshness(value: AcceptedAgentStatuses): () => boolean {
    if (!AcceptedAgentStatuses.isRealInstance(value)) {
      return () => true
    }
    const internal = value.#internal
    const version = internal.draftVersion
    return () => internal.draftVersion === version
  }
  /** Trusted static preparation on a verified real instance, bypassing any prototype/Proxy override. */
  static prepareTrusted(value: AcceptedAgentStatuses, base?: AcceptedAgentStatuses): () => void {
    return AcceptedAgentStatuses.prototype.prepare.call(value, base)
  }
  subscribe(key: string, listener: () => void): () => void {
    return this.projection.subscribe(`status\0${key}`, listener)
  }
  subscribeChanges(listener: (keys: ReadonlySet<string> | null) => void): () => void {
    return this.projection.subscribeChanges(listener)
  }
  sharesOwner(other: AcceptedAgentStatuses): boolean {
    return AcceptedAgentStatuses.sameOwner(this, other)
  }
  get size(): number {
    return this.#internal.pending ? this.#internal.count : this.#rows.size
  }
  get(key: string): AgentStatusEntry | undefined {
    const { pending } = this.#internal
    return pending?.has(key) ? (pending.get(key) ?? undefined) : this.#rows.get(key)
  }
  has(key: string): boolean {
    return this.get(key) !== undefined
  }
  #forkDraft(): AcceptedAgentStatuses {
    const src = this.#internal
    if (src.pending) {
      return this
    }
    const draft = new AcceptedAgentStatuses(
      this.#rows,
      this.projection,
      this.#sessionTabIndex,
      this.#ownerHead
    )
    initDraftInternalState(draft.#internal, src)
    return draft
  }
  replace(replacements: Iterable<AgentStatusReplacement>): AcceptedAgentStatuses {
    const draft = this.#forkDraft()
    const state = draft.#internal
    for (const [key, value] of replacements) {
      const prior = draft.get(key)
      if (prior === (value ?? undefined)) {
        continue
      }
      if (value === null && prior) {
        state.count--
      } else if (value !== null && !prior) {
        state.count++
        if (draft.#rows.has(key) && state.pending!.has(key)) {
          state.moved.add(key)
        }
        state.pending!.delete(key)
      }
      state.pending!.set(key, value)
      state.operations.push([key, value])
      state.draftVersion += 1
    }
    return state.operations.length ? draft : this
  }
  refresh(keys: readonly string[]): AcceptedAgentStatuses {
    // Materialize caller keys before forking so a getter committing this draft still yields a fresh pending handle.
    const ownedKeys = keys.length > 0 ? Array.from(keys) : EMPTY_AGENT_STATUS_REFRESHES
    const draft = this.#forkDraft()
    draft.#internal.refreshes = ownedKeys
    draft.#internal.draftVersion += 1
    return draft
  }
  wasMoved(key: string): boolean {
    return this.#internal.moved.has(key)
  }
  hasSessionTab(tabId: string): boolean {
    const { pending, moved } = this.#internal
    return this.#sessionTabIndex.hasTab(this.#rows, pending, moved, tabId)
  }
  sessionKeysForTab(tabId: string): Iterable<string> {
    const { pending, moved } = this.#internal
    return this.#sessionTabIndex.keysForTab(this.#rows, pending, moved, tabId)
  }
  sessionTabIds(): Iterable<string> {
    return this.#sessionTabIndex.tabIds(this.#rows, this.#internal.pending)
  }
  /** Tabs whose live session identity or iteration order changed since `previous`; null means resync. */
  sessionTabChangesSince(previous: AcceptedAgentStatuses): ReadonlySet<string> | null {
    const cur = this.#internal
    if (!(#internal in previous) || !this.sharesOwner(previous)) {
      return null
    }
    const prev = previous.#internal
    if (cur.pending !== null || prev.pending !== null) {
      return null
    }
    if (
      cur.sessionRevision === prev.sessionRevision &&
      cur.sessionTabCursor === prev.sessionTabCursor
    ) {
      return EMPTY_TAB_CHANGES
    }
    return this.#sessionTabIndex.journal.since(prev.sessionTabCursor)
  }
  *keysForTab(tabId: string): IterableIterator<string> {
    const { pending } = this.#internal
    if (!pending || pending.size === 0) {
      for (const key of this.projection.tabKeys(tabId)) {
        if (this.#rows.has(key)) {
          yield key
        }
      }
      return
    }
    const yielded = new Set<string>()
    for (const key of this.projection.tabKeys(tabId)) {
      if (this.has(key)) {
        yielded.add(key)
        yield key
      }
    }
    const prefix = `${tabId}:`
    for (const key of pending.keys()) {
      if (!yielded.has(key) && key.startsWith(prefix) && this.has(key)) {
        yield key
      }
    }
  }
  pendingKey(key: string): boolean {
    return this.#internal.pending?.has(key) ?? false
  }
  get replacementCount(): number {
    return this.#internal.operations.length
  }
  *replacementsSince(offset: number): IterableIterator<AgentStatusReplacement> {
    const { operations } = this.#internal
    for (let index = offset; index < operations.length; index++) {
      yield [operations[index][0], operations[index][1]]
    }
  }
  stagedKeys(): IterableIterator<string> {
    return (this.#internal.pending ?? EMPTY_PENDING_MAP).keys()
  }
  changes(): AgentStatusChange[] {
    const { pending, moved } = this.#internal
    if (!pending || pending.size === 0) {
      return EMPTY_CHANGES
    }
    const changes: AgentStatusChange[] = []
    for (const key of pending.keys()) {
      const previous = this.#rows.get(key)
      const current = this.get(key)
      if (previous !== current || moved.has(key)) {
        changes.push({ paneKey: key, previous, current })
      }
    }
    return changes
  }
  hasPendingChanges(): boolean {
    const { pending, operations, moved, refreshes } = this.#internal
    return Boolean(pending || operations.length > 0 || moved.size > 0 || refreshes.length > 0)
  }
  /** Materialize fallible facts before either owner or presentation is published. */
  prepare(base?: AcceptedAgentStatuses): () => void {
    if (!this.hasPendingChanges()) {
      return NOOP_COMMIT
    }
    return prepareAcceptedAgentStatusCommit({
      internal: this.#internal,
      rows: this.#rows,
      sessionTabIndex: this.#sessionTabIndex,
      ownerHead: this.#ownerHead,
      changes: this.changes(),
      baseTitleRev: base?.titleRevision ?? 0,
      baseSessionRev: base?.sessionRevision ?? 0
    })
  }
  capture(): AcceptedAgentStatuses {
    const captured = new AcceptedAgentStatuses(new Map(this), this.projection.capture())
    captured.#internal.titleRevision = this.#internal.titleRevision
    captured.#internal.sessionRevision = this.#internal.sessionRevision
    return captured
  }
  *entries(): MapIterator<[string, AgentStatusEntry]> {
    const { pending, moved } = this.#internal
    for (const [key, value] of this.#rows) {
      if (moved.has(key)) {
        continue
      }
      const next = pending?.has(key) ? pending.get(key) : value
      if (next) {
        yield [key, next]
      }
    }
    if (pending) {
      for (const [key, value] of pending) {
        if (value && (!this.#rows.has(key) || moved.has(key))) {
          yield [key, value]
        }
      }
    }
  }
  *keys(): MapIterator<string> {
    for (const [key] of this) {
      yield key
    }
  }
  *values(): MapIterator<AgentStatusEntry> {
    for (const [, value] of this) {
      yield value
    }
  }
  [Symbol.iterator](): MapIterator<[string, AgentStatusEntry]> {
    return this.entries()
  }
  forEach(
    callback: (
      value: AgentStatusEntry,
      key: string,
      map: ReadonlyMap<string, AgentStatusEntry>
    ) => void,
    thisArg?: unknown
  ): void {
    for (const [key, value] of this) {
      callback.call(thisArg, value, key, this)
    }
  }
}
export function acceptedAgentStatuses(
  rows: Iterable<readonly [string, AgentStatusEntry]> = []
): AcceptedAgentStatuses {
  return new AcceptedAgentStatuses(new Map(rows))
}
