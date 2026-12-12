import { AgentStatusProjection } from '../projection/agent-status-projection'
import type { AgentStatusChange } from '../contracts/agent-status-contract'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  AcceptedAgentStatusSessionTabIndex,
  collectSessionRevisionChanges,
  createAcceptedAgentStatusInternalState,
  EMPTY_AGENT_STATUS_REFRESHES,
  initDraftInternalState,
  sessionTabIdOf,
  type AcceptedAgentStatusInternalState
} from './accepted-agent-status-session-tab-index'

export type AgentStatusReplacement = readonly [string, AgentStatusEntry | null]

const EMPTY_PENDING_MAP = new Map<string, AgentStatusEntry | null>()
const EMPTY_CHANGES: AgentStatusChange[] = []
const EMPTY_TAB_CHANGES: ReadonlySet<string> = new Set()
const NOOP_COMMIT = (): void => {}

/** Live read handle; capture() is the explicit historical-snapshot boundary. Records are immutable. */
export class AcceptedAgentStatuses implements ReadonlyMap<string, AgentStatusEntry> {
  readonly [Symbol.toStringTag] = 'AcceptedAgentStatuses'
  // Internal mutable state keeps finalization immune to frozen handles or caller Proxy traps.
  private readonly internal: AcceptedAgentStatusInternalState

  get titleRevision(): number {
    return this.internal.titleRevision
  }
  /** Like titleRevision, but over every agent's session identity (the saved terminal names read it). */
  get sessionRevision(): number {
    return this.internal.sessionRevision
  }
  get commitSeq(): number {
    return this.internal.commitSeq
  }
  get refreshKeys(): readonly string[] {
    return this.internal.refreshes
  }

  constructor(
    private readonly rows = new Map<string, AgentStatusEntry>(),
    readonly projection = new AgentStatusProjection(),
    private readonly sessionTabIndex = new AcceptedAgentStatusSessionTabIndex(),
    private readonly ownerHead = { titleRevision: 0, sessionRevision: 0, commitSeq: 0 }
  ) {
    this.internal = createAcceptedAgentStatusInternalState(
      rows.size,
      sessionTabIndex.journal.cursor()
    )
  }
  /** Returns a getter-free closure checking whether this handle's pending state changed since capture. */
  captureFreshnessCheck(): () => boolean {
    const internal = this.internal
    const version = internal.draftVersion
    return () => internal.draftVersion === version
  }
  subscribe(key: string, listener: () => void): () => void {
    return this.projection.subscribe(`status\0${key}`, listener)
  }
  subscribeChanges(listener: (keys: ReadonlySet<string> | null) => void): () => void {
    return this.projection.subscribeChanges(listener)
  }
  sharesOwner(other: AcceptedAgentStatuses): boolean {
    return this.rows === other.rows
  }
  get size(): number {
    return this.internal.pending ? this.internal.count : this.rows.size
  }
  get(key: string): AgentStatusEntry | undefined {
    const { pending } = this.internal
    return pending?.has(key) ? (pending.get(key) ?? undefined) : this.rows.get(key)
  }
  has(key: string): boolean {
    return this.get(key) !== undefined
  }
  private forkDraft(): AcceptedAgentStatuses {
    const src = this.internal
    if (src.pending) {
      return this
    }
    const draft = new AcceptedAgentStatuses(
      this.rows,
      this.projection,
      this.sessionTabIndex,
      this.ownerHead
    )
    initDraftInternalState(draft.internal, src)
    return draft
  }
  replace(replacements: Iterable<AgentStatusReplacement>): AcceptedAgentStatuses {
    const draft = this.forkDraft()
    const state = draft.internal
    for (const [key, value] of replacements) {
      const prior = draft.get(key)
      if (prior === (value ?? undefined)) {
        continue
      }
      if (value === null && prior) {
        state.count--
      } else if (value !== null && !prior) {
        state.count++
        if (draft.rows.has(key) && state.pending!.has(key)) {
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
    const draft = this.forkDraft()
    draft.internal.refreshes = ownedKeys
    draft.internal.draftVersion += 1
    return draft
  }
  wasMoved(key: string): boolean {
    return this.internal.moved.has(key)
  }
  hasSessionTab(tabId: string): boolean {
    const { pending, moved } = this.internal
    return this.sessionTabIndex.hasTab(this.rows, pending, moved, tabId)
  }
  sessionKeysForTab(tabId: string): Iterable<string> {
    const { pending, moved } = this.internal
    return this.sessionTabIndex.keysForTab(this.rows, pending, moved, tabId)
  }
  sessionTabIds(): Iterable<string> {
    return this.sessionTabIndex.tabIds(this.rows, this.internal.pending)
  }
  /** Tabs whose live session identity or iteration order changed since `previous`; null means resync. */
  sessionTabChangesSince(previous: AcceptedAgentStatuses): ReadonlySet<string> | null {
    const cur = this.internal
    const prev = previous.internal
    if (!this.sharesOwner(previous) || cur.pending !== null || prev.pending !== null) {
      return null
    }
    if (
      cur.sessionRevision === prev.sessionRevision &&
      cur.sessionTabCursor === prev.sessionTabCursor
    ) {
      return EMPTY_TAB_CHANGES
    }
    return this.sessionTabIndex.journal.since(prev.sessionTabCursor)
  }
  *keysForTab(tabId: string): IterableIterator<string> {
    const { pending } = this.internal
    if (!pending || pending.size === 0) {
      for (const key of this.projection.tabKeys(tabId)) {
        if (this.rows.has(key)) {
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
    return this.internal.pending?.has(key) ?? false
  }
  get replacementCount(): number {
    return this.internal.operations.length
  }
  *replacementsSince(offset: number): IterableIterator<AgentStatusReplacement> {
    const { operations } = this.internal
    for (let index = offset; index < operations.length; index++) {
      yield operations[index]
    }
  }
  stagedKeys(): IterableIterator<string> {
    return (this.internal.pending ?? EMPTY_PENDING_MAP).keys()
  }
  changes(): AgentStatusChange[] {
    const { pending, moved } = this.internal
    if (!pending || pending.size === 0) {
      return EMPTY_CHANGES
    }
    const changes: AgentStatusChange[] = []
    for (const key of pending.keys()) {
      const previous = this.rows.get(key),
        current = this.get(key)
      if (previous !== current || moved.has(key)) {
        changes.push({ paneKey: key, previous, current })
      }
    }
    return changes
  }
  hasPendingChanges(): boolean {
    const { pending, operations, moved, refreshes } = this.internal
    return Boolean(pending || operations.length > 0 || moved.size > 0 || refreshes.length > 0)
  }
  /** Materialize fallible facts before either owner or presentation is published. */
  prepare(base?: AcceptedAgentStatuses): () => void {
    if (!this.hasPendingChanges()) {
      return NOOP_COMMIT
    }
    const internal = this.internal
    const rows = this.rows
    const sessionTabIndex = this.sessionTabIndex
    const ownerHead = this.ownerHead
    const changes = this.changes()
    const operations = internal.operations.slice()
    const opTabIds = operations.map(([, v]) => (v?.providerSession?.id ? sessionTabIdOf(v) : null))
    const revisionDelta =
      changes.length > 0
        ? collectSessionRevisionChanges(changes, internal.moved)
        : { titleChanged: false, sessionChanged: false, changedTabs: null }
    const titleRevision =
      Math.max(this.titleRevision, ownerHead.titleRevision, base?.titleRevision ?? 0) +
      Number(revisionDelta.titleChanged)
    const sessionRevision =
      Math.max(this.sessionRevision, ownerHead.sessionRevision, base?.sessionRevision ?? 0) +
      Number(revisionDelta.sessionChanged)
    const changedSessionTabs = revisionDelta.changedTabs
    return () => {
      for (let i = 0; i < operations.length; i += 1) {
        const [key, value] = operations[i]
        sessionTabIndex.applyOperation(key, value, opTabIds[i])
        if (value === null) {
          rows.delete(key)
        } else {
          rows.set(key, value)
        }
      }
      internal.titleRevision = titleRevision
      internal.sessionRevision = sessionRevision
      ownerHead.titleRevision = titleRevision
      ownerHead.sessionRevision = sessionRevision
      internal.commitSeq = ++ownerHead.commitSeq
      if (changedSessionTabs?.size) {
        sessionTabIndex.journal.publish(changedSessionTabs)
      }
      internal.sessionTabCursor = sessionTabIndex.journal.cursor()
      internal.pending = null
      internal.operations = internal.operations.length > 0 ? [] : internal.operations
      internal.moved.clear()
      internal.refreshes = EMPTY_AGENT_STATUS_REFRESHES
    }
  }
  capture(): AcceptedAgentStatuses {
    const captured = new AcceptedAgentStatuses(new Map(this), this.projection.capture())
    captured.internal.titleRevision = this.internal.titleRevision
    captured.internal.sessionRevision = this.internal.sessionRevision
    return captured
  }
  *entries(): MapIterator<[string, AgentStatusEntry]> {
    const { pending, moved } = this.internal
    for (const [key, value] of this.rows) {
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
        if (value && (!this.rows.has(key) || moved.has(key))) {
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
