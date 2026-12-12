import { AgentStatusProjection } from '../projection/agent-status-projection'
import type { AgentStatusChange } from '../contracts/agent-status-contract'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  AcceptedAgentStatusSessionTabIndex,
  collectSessionRevisionChanges,
  sessionTabIdOf
} from './accepted-agent-status-session-tab-index'

export type AgentStatusReplacement = readonly [string, AgentStatusEntry | null]

const EMPTY_PENDING_MAP = new Map<string, AgentStatusEntry | null>()
const EMPTY_CHANGES: AgentStatusChange[] = []
const EMPTY_REFRESHES: readonly string[] = []
const EMPTY_TAB_CHANGES: ReadonlySet<string> = new Set()
const NOOP_COMMIT = (): void => {}

/** Live read handle; capture() is the explicit historical-snapshot boundary. Records are immutable. */
export class AcceptedAgentStatuses implements ReadonlyMap<string, AgentStatusEntry> {
  readonly [Symbol.toStringTag] = 'AcceptedAgentStatuses'
  titleRevision = 0
  /** Like titleRevision, but over every agent's session identity (the saved terminal names read it). */
  sessionRevision = 0
  commitSeq = 0
  private draftVersion = 0
  private sessionTabCursor: number
  private pending: Map<string, AgentStatusEntry | null> | null = null
  private operations: AgentStatusReplacement[] = []
  private moved = new Set<string>()
  private refreshes: readonly string[] = EMPTY_REFRESHES
  get refreshKeys(): readonly string[] {
    return this.refreshes
  }
  get version(): number {
    return this.draftVersion
  }
  private count: number
  constructor(
    private readonly rows = new Map<string, AgentStatusEntry>(),
    readonly projection = new AgentStatusProjection(),
    private readonly sessionTabIndex = new AcceptedAgentStatusSessionTabIndex(),
    private readonly ownerHead = { titleRevision: 0, sessionRevision: 0, commitSeq: 0 }
  ) {
    this.count = rows.size
    this.sessionTabCursor = sessionTabIndex.journal.cursor()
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
    return this.pending ? this.count : this.rows.size
  }

  get(key: string): AgentStatusEntry | undefined {
    return this.pending?.has(key) ? (this.pending.get(key) ?? undefined) : this.rows.get(key)
  }
  has(key: string): boolean {
    return this.get(key) !== undefined
  }
  private forkDraft(): AcceptedAgentStatuses {
    if (this.pending) {
      return this
    }
    const draft = new AcceptedAgentStatuses(
      this.rows,
      this.projection,
      this.sessionTabIndex,
      this.ownerHead
    )
    draft.titleRevision = this.titleRevision
    draft.sessionRevision = this.sessionRevision
    draft.commitSeq = this.commitSeq
    draft.sessionTabCursor = this.sessionTabCursor
    draft.pending = new Map()
    return draft
  }
  replace(replacements: Iterable<AgentStatusReplacement>): AcceptedAgentStatuses {
    const draft = this.forkDraft()
    for (const [key, value] of replacements) {
      const prior = draft.get(key)
      if (prior === (value ?? undefined)) {
        continue
      }
      if (value === null && prior) {
        draft.count--
      } else if (value !== null && !prior) {
        draft.count++
        if (draft.rows.has(key) && draft.pending!.has(key)) {
          draft.moved.add(key)
        }
        draft.pending!.delete(key)
      }
      draft.pending!.set(key, value)
      draft.operations.push([key, value])
      draft.draftVersion += 1
    }
    return draft.operations.length ? draft : this
  }

  refresh(keys: readonly string[]): AcceptedAgentStatuses {
    const draft = this.forkDraft()
    draft.refreshes = keys.length > 0 ? Array.from(keys) : EMPTY_REFRESHES
    draft.draftVersion += 1
    return draft
  }

  wasMoved(key: string): boolean {
    return this.moved.has(key)
  }

  hasSessionTab(tabId: string): boolean {
    return this.sessionTabIndex.hasTab(this.rows, this.pending, this.moved, tabId)
  }
  sessionKeysForTab(tabId: string): Iterable<string> {
    return this.sessionTabIndex.keysForTab(this.rows, this.pending, this.moved, tabId)
  }
  sessionTabIds(): Iterable<string> {
    return this.sessionTabIndex.tabIds(this.rows, this.pending)
  }
  /** Tabs whose live session identity or iteration order changed since `previous`; null means resync. */
  sessionTabChangesSince(previous: AcceptedAgentStatuses): ReadonlySet<string> | null {
    if (!this.sharesOwner(previous) || this.pending !== null || previous.pending !== null) {
      return null
    }
    if (
      this.sessionRevision === previous.sessionRevision &&
      this.sessionTabCursor === previous.sessionTabCursor
    ) {
      return EMPTY_TAB_CHANGES
    }
    return this.sessionTabIndex.journal.since(previous.sessionTabCursor)
  }

  *keysForTab(tabId: string): IterableIterator<string> {
    if (!this.pending || this.pending.size === 0) {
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
    for (const key of this.pending.keys()) {
      if (!yielded.has(key) && key.startsWith(prefix) && this.has(key)) {
        yield key
      }
    }
  }

  pendingKey(key: string): boolean {
    return this.pending?.has(key) ?? false
  }
  get replacementCount(): number {
    return this.operations.length
  }
  *replacementsSince(offset: number): IterableIterator<AgentStatusReplacement> {
    for (let index = offset; index < this.operations.length; index++) {
      yield this.operations[index]
    }
  }
  stagedKeys(): IterableIterator<string> {
    return (this.pending ?? EMPTY_PENDING_MAP).keys()
  }

  changes(): AgentStatusChange[] {
    if (!this.pending || this.pending.size === 0) {
      return EMPTY_CHANGES
    }
    const changes: AgentStatusChange[] = []
    for (const key of this.pending.keys()) {
      const previous = this.rows.get(key),
        current = this.get(key)
      if (previous !== current || this.moved.has(key)) {
        changes.push({ paneKey: key, previous, current })
      }
    }
    return changes
  }

  hasPendingChanges(): boolean {
    return Boolean(
      this.pending || this.operations.length > 0 || this.moved.size > 0 || this.refreshes.length > 0
    )
  }
  /** Materialize fallible facts before either owner or presentation is published. */
  prepare(base?: AcceptedAgentStatuses): () => void {
    if (!this.hasPendingChanges()) {
      return NOOP_COMMIT
    }
    const changes = this.changes()
    const operations = this.operations.slice()
    const opTabIds = operations.map(([, v]) => (v?.providerSession?.id ? sessionTabIdOf(v) : null))
    const revisionDelta =
      changes.length > 0
        ? collectSessionRevisionChanges(changes, this.moved)
        : { titleChanged: false, sessionChanged: false, changedTabs: null }
    const titleRevision =
      Math.max(this.titleRevision, this.ownerHead.titleRevision, base?.titleRevision ?? 0) +
      Number(revisionDelta.titleChanged)
    const sessionRevision =
      Math.max(this.sessionRevision, this.ownerHead.sessionRevision, base?.sessionRevision ?? 0) +
      Number(revisionDelta.sessionChanged)
    const changedSessionTabs = revisionDelta.changedTabs
    return () => {
      for (let i = 0; i < operations.length; i += 1) {
        const [key, value] = operations[i]
        this.sessionTabIndex.applyOperation(key, value, opTabIds[i])
        if (value === null) {
          this.rows.delete(key)
        } else {
          this.rows.set(key, value)
        }
      }
      this.titleRevision = titleRevision
      this.sessionRevision = sessionRevision
      this.ownerHead.titleRevision = titleRevision
      this.ownerHead.sessionRevision = sessionRevision
      this.commitSeq = ++this.ownerHead.commitSeq
      if (changedSessionTabs?.size) {
        this.sessionTabIndex.journal.publish(changedSessionTabs)
      }
      this.sessionTabCursor = this.sessionTabIndex.journal.cursor()
      this.pending = null
      this.operations = this.operations.length > 0 ? [] : this.operations
      this.moved.clear()
      this.refreshes = EMPTY_REFRESHES
    }
  }

  capture(): AcceptedAgentStatuses {
    const captured = new AcceptedAgentStatuses(new Map(this), this.projection.capture())
    captured.titleRevision = this.titleRevision
    captured.sessionRevision = this.sessionRevision
    return captured
  }

  *entries(): MapIterator<[string, AgentStatusEntry]> {
    for (const [key, value] of this.rows) {
      if (this.moved.has(key)) {
        continue
      }
      const next = this.pending?.has(key) ? this.pending.get(key) : value
      if (next) {
        yield [key, next]
      }
    }
    if (this.pending) {
      for (const [key, value] of this.pending) {
        if (value && (!this.rows.has(key) || this.moved.has(key))) {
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
