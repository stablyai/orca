import { KeyedChangeJournal } from '#shared/collections/keyed-change-journal'
import { AgentStatusProjection } from '../projection/agent-status-projection'
import type { AgentStatusChange } from '../contracts/agent-status-contract'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { isDeliveryOnlyStatusChange } from './delivery-only-status-change'
import {
  AcceptedAgentStatusSessionTabIndex,
  collectSessionRevisionChanges
} from './accepted-agent-status-session-tab-index'
import {
  AcceptedAgentStatusOrchestrationIndex,
  collectOrchestrationRevisionChanges
} from './accepted-agent-status-orchestration-index'

type AgentStatusReplacement = readonly [string, AgentStatusEntry | null]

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
  /** Holds still while writes move only delivery clocks, so views that never show those can skip them. */
  contentRevision = 0
  private embeddedOrchestrationRevision: number
  private sessionTabCursor: number
  private worktreeAttributionCursor: number
  private rowCursor: number
  private pending: Map<string, AgentStatusEntry | null> | null = null
  private operations: AgentStatusReplacement[] = []
  private moved = new Set<string>()
  private refreshes: readonly string[] = EMPTY_REFRESHES
  get refreshKeys(): readonly string[] {
    return this.refreshes
  }
  private count: number

  constructor(
    private readonly rows = new Map<string, AgentStatusEntry>(),
    readonly projection = new AgentStatusProjection(),
    private readonly sessionTabIndex = new AcceptedAgentStatusSessionTabIndex(),
    private readonly orchestrationIndex = new AcceptedAgentStatusOrchestrationIndex(),
    private readonly rowJournal = new KeyedChangeJournal()
  ) {
    this.count = rows.size
    this.embeddedOrchestrationRevision = orchestrationIndex.embeddedRevision
    this.sessionTabCursor = sessionTabIndex.journal.cursor()
    this.worktreeAttributionCursor = orchestrationIndex.worktreeJournal.cursor()
    this.rowCursor = rowJournal.cursor()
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

  private draftHandle(): {
    draft: AcceptedAgentStatuses
    pending: Map<string, AgentStatusEntry | null>
  } {
    const draft = this.pending
      ? this
      : new AcceptedAgentStatuses(
          this.rows,
          this.projection,
          this.sessionTabIndex,
          this.orchestrationIndex,
          this.rowJournal
        )
    draft.titleRevision = this.titleRevision
    draft.sessionRevision = this.sessionRevision
    draft.contentRevision = this.contentRevision
    draft.embeddedOrchestrationRevision = this.embeddedOrchestrationRevision
    draft.sessionTabCursor = this.sessionTabCursor
    draft.worktreeAttributionCursor = this.worktreeAttributionCursor
    draft.rowCursor = this.rowCursor
    const pending = (draft.pending ??= new Map())
    return { draft, pending }
  }

  replace(replacements: Iterable<AgentStatusReplacement>): AcceptedAgentStatuses {
    const { draft, pending } = this.draftHandle()
    for (const [key, value] of replacements) {
      const prior = draft.get(key)
      if (prior === (value ?? undefined)) {
        continue
      }
      if (value === null && prior) {
        draft.count--
      } else if (value !== null && !prior) {
        draft.count++
        if (draft.rows.has(key) && pending.has(key)) {
          draft.moved.add(key)
        }
        pending.delete(key)
      }
      pending.set(key, value)
      draft.operations.push([key, value])
    }
    return draft.operations.length ? draft : this
  }

  refresh(keys: readonly string[]): AcceptedAgentStatuses {
    const { draft } = this.draftHandle()
    draft.refreshes = keys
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

  /** True when both committed handles share the current embedded-orchestration view. */
  sameEmbeddedOrchestration(other: AcceptedAgentStatuses): boolean {
    const current = this.orchestrationIndex.embeddedRevision
    return (
      this.sharesOwner(other) &&
      this.pending === null &&
      other.pending === null &&
      this.embeddedOrchestrationRevision === current &&
      other.embeddedOrchestrationRevision === current
    )
  }

  embeddedOrchestrationEntries(): Iterable<AgentStatusEntry> {
    if (this.pending && this.pending.size > 0) {
      return this.draftEmbeddedOrchestrationEntries()
    }
    return this.orchestrationIndex.embedded(this.rows)
  }

  /** Pane keys whose live row changed since `previous`; null means resync. */
  rowChangesSince(previous: AcceptedAgentStatuses): ReadonlySet<string> | null {
    const currentCursor = this.rowJournal.cursor()
    if (
      !this.sharesOwner(previous) ||
      this.pending !== null ||
      previous.pending !== null ||
      this.rowCursor !== currentCursor ||
      previous.rowCursor > currentCursor
    ) {
      return null
    }
    return previous.rowCursor === currentCursor
      ? EMPTY_TAB_CHANGES
      : this.rowJournal.since(previous.rowCursor)
  }

  /** Pane keys whose live worktreeId changed since `previous`; null means resync. */
  worktreeAttributionChangesSince(previous: AcceptedAgentStatuses): ReadonlySet<string> | null {
    const currentCursor = this.orchestrationIndex.worktreeJournal.cursor()
    if (
      !this.sharesOwner(previous) ||
      this.pending !== null ||
      previous.pending !== null ||
      this.worktreeAttributionCursor !== currentCursor ||
      previous.worktreeAttributionCursor > currentCursor
    ) {
      return null
    }
    if (previous.worktreeAttributionCursor === currentCursor) {
      return EMPTY_TAB_CHANGES
    }
    return this.orchestrationIndex.worktreeJournal.since(previous.worktreeAttributionCursor)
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

  /** Materialize fallible facts before either owner or presentation is published. */
  prepare(): () => void {
    if (
      !this.pending &&
      this.operations.length === 0 &&
      this.moved.size === 0 &&
      this.refreshes.length === 0
    ) {
      return NOOP_COMMIT
    }
    const changes = this.changes()
    const revisionDelta =
      changes.length > 0
        ? collectSessionRevisionChanges(changes, this.moved)
        : { titleChanged: false, sessionChanged: false, changedTabs: null }
    const orchestrationDelta =
      changes.length > 0
        ? collectOrchestrationRevisionChanges(changes, this.moved)
        : { embeddedChanged: false, changedWorktreeKeys: null }
    const titleRevision = this.titleRevision + Number(revisionDelta.titleChanged)
    const sessionRevision = this.sessionRevision + Number(revisionDelta.sessionChanged)
    const changedSessionTabs = revisionDelta.changedTabs
    const changedWorktreeKeys = orchestrationDelta.changedWorktreeKeys
    const changedRowKeys =
      changes.length > 0 && changes.length <= 4096
        ? new Set(changes.map(({ paneKey }) => paneKey))
        : null
    const now = Date.now()
    const contentChanged =
      this.moved.size > 0 ||
      this.refreshes.length > 0 ||
      changes.some(({ previous, current }) => !isDeliveryOnlyStatusChange(previous, current, now))
    const contentRevision = this.contentRevision + Number(contentChanged)
    return () => {
      this.contentRevision = contentRevision
      this.titleRevision = titleRevision
      this.sessionRevision = sessionRevision
      if (orchestrationDelta.embeddedChanged) {
        this.orchestrationIndex.embeddedRevision += 1
      }
      this.embeddedOrchestrationRevision = this.orchestrationIndex.embeddedRevision
      for (const [key, value] of this.operations) {
        const existedInRows = this.rows.has(key)
        this.sessionTabIndex.applyOperation(key, value)
        this.orchestrationIndex.applyOperation(key, value, existedInRows)
        if (value === null) {
          this.rows.delete(key)
        } else {
          this.rows.set(key, value)
        }
      }
      if (changedSessionTabs && changedSessionTabs.size > 0) {
        this.sessionTabIndex.journal.publish(changedSessionTabs)
      }
      this.sessionTabCursor = this.sessionTabIndex.journal.cursor()
      if (changedWorktreeKeys && changedWorktreeKeys.size > 0) {
        this.orchestrationIndex.worktreeJournal.publish(changedWorktreeKeys)
      }
      this.worktreeAttributionCursor = this.orchestrationIndex.worktreeJournal.cursor()
      if (changes.length > 0) {
        this.rowJournal.publish(changedRowKeys)
      }
      this.rowCursor = this.rowJournal.cursor()
      this.pending = null
      if (this.operations.length > 0) {
        this.operations = []
      }
      if (this.moved.size > 0) {
        this.moved.clear()
      }
      this.refreshes = EMPTY_REFRESHES
    }
  }

  capture(): AcceptedAgentStatuses {
    const captured = new AcceptedAgentStatuses(new Map(this), this.projection.capture())
    captured.titleRevision = this.titleRevision
    captured.sessionRevision = this.sessionRevision
    captured.contentRevision = this.contentRevision
    return captured
  }

  // Only drafts need to merge the pending replacements with the published rows.
  entries(): MapIterator<[string, AgentStatusEntry]> {
    return this.pending ? this.draftEntries() : this.rows.entries()
  }
  keys(): MapIterator<string> {
    return this.pending ? this.draftKeys() : this.rows.keys()
  }
  values(): MapIterator<AgentStatusEntry> {
    return this.pending ? this.draftValues() : this.rows.values()
  }

  private *draftEntries(): MapIterator<[string, AgentStatusEntry]> {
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
  private *draftKeys(): MapIterator<string> {
    for (const [key] of this) {
      yield key
    }
  }
  private *draftValues(): MapIterator<AgentStatusEntry> {
    for (const [, value] of this) {
      yield value
    }
  }
  private *draftEmbeddedOrchestrationEntries(): IterableIterator<AgentStatusEntry> {
    for (const entry of this.values()) {
      if (entry.orchestration?.parentPaneKey) {
        yield entry
      }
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
