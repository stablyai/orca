import { AgentStatusProjection } from '../projection/agent-status-projection'
import type { AgentStatusChange } from '../contracts/agent-status-contract'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { AcceptedAgentStatusSessionTabIndex } from './accepted-agent-status-session-tab-index'
import {
  createAcceptedAgentStatusInternalState,
  EMPTY_AGENT_STATUS_REFRESHES,
  getRegisteredStatusHandle,
  initDraftInternalState,
  prepareAcceptedAgentStatusCommit,
  registerAcceptedAgentStatusHandle,
  type AcceptedAgentStatusOwnerHead
} from './accepted-agent-status-commit'

export type AgentStatusReplacement = readonly [string, AgentStatusEntry | null]

const EMPTY_PENDING_MAP = new Map<string, AgentStatusEntry | null>()
const EMPTY_CHANGES: AgentStatusChange[] = []
const EMPTY_TAB_CHANGES: ReadonlySet<string> = new Set()
const NOOP_COMMIT = (): void => {}

let checkingSharesOwner = false

/** Live read handle; capture() is the explicit historical-snapshot boundary. Records are immutable. */
export class AcceptedAgentStatuses implements ReadonlyMap<string, AgentStatusEntry> {
  readonly [Symbol.toStringTag] = 'AcceptedAgentStatuses'
  readonly projection: AgentStatusProjection
  readonly titleRevision!: number
  /** Like titleRevision, but over every agent's session identity (the saved terminal names read it). */
  readonly sessionRevision!: number
  readonly commitSeq!: number
  readonly draftVersion!: number
  readonly refreshKeys!: readonly string[]
  readonly size!: number
  readonly replacementCount!: number

  readonly subscribe: (key: string, listener: () => void) => () => void
  readonly subscribeChanges: (listener: (keys: ReadonlySet<string> | null) => void) => () => void
  readonly sharesOwner: (other: AcceptedAgentStatuses) => boolean
  readonly get: (key: string) => AgentStatusEntry | undefined
  readonly has: (key: string) => boolean
  readonly replace: (replacements: Iterable<AgentStatusReplacement>) => AcceptedAgentStatuses
  readonly refresh: (keys: readonly string[]) => AcceptedAgentStatuses
  readonly wasMoved: (key: string) => boolean
  readonly hasSessionTab: (tabId: string) => boolean
  readonly sessionKeysForTab: (tabId: string) => Iterable<string>
  readonly sessionTabIds: () => Iterable<string>
  readonly sessionTabChangesSince: (previous: AcceptedAgentStatuses) => ReadonlySet<string> | null
  readonly keysForTab: (tabId: string) => IterableIterator<string>
  readonly pendingKey: (key: string) => boolean
  readonly replacementsSince: (offset: number) => IterableIterator<AgentStatusReplacement>
  readonly stagedKeys: () => IterableIterator<string>
  readonly changes: () => AgentStatusChange[]
  readonly hasPendingChanges: () => boolean
  readonly prepare: (base?: AcceptedAgentStatuses) => () => void
  readonly capture: () => AcceptedAgentStatuses
  readonly entries: () => MapIterator<[string, AgentStatusEntry]>
  readonly keys: () => MapIterator<string>
  readonly values: () => MapIterator<AgentStatusEntry>
  readonly [Symbol.iterator]!: () => MapIterator<[string, AgentStatusEntry]>
  readonly forEach: (
    callback: (
      value: AgentStatusEntry,
      key: string,
      map: ReadonlyMap<string, AgentStatusEntry>
    ) => void,
    thisArg?: unknown
  ) => void

  constructor(
    rows = new Map<string, AgentStatusEntry>(),
    projection = new AgentStatusProjection(),
    sessionTabIndex = new AcceptedAgentStatusSessionTabIndex(),
    ownerHead: AcceptedAgentStatusOwnerHead = { titleRevision: 0, sessionRevision: 0, commitSeq: 0 }
  ) {
    // Store all mutable handle internals in lexical closures so neither Object.freeze nor caller Proxies can intercept or corrupt them, while transparent/forwarding Proxies continue to work seamlessly.
    this.projection = projection
    const internal = createAcceptedAgentStatusInternalState(
      rows.size,
      sessionTabIndex.journal.cursor()
    )
    registerAcceptedAgentStatusHandle(this, internal, rows)

    Object.defineProperties(this, {
      titleRevision: { get: () => internal.titleRevision, enumerable: true },
      sessionRevision: { get: () => internal.sessionRevision, enumerable: true },
      commitSeq: { get: () => internal.commitSeq, enumerable: true },
      draftVersion: { get: () => internal.draftVersion, enumerable: true },
      refreshKeys: { get: () => internal.refreshes, enumerable: true },
      size: { get: () => (internal.pending ? internal.count : rows.size), enumerable: true },
      replacementCount: { get: () => internal.operations.length, enumerable: true }
    })

    const getEntry = (key: string): AgentStatusEntry | undefined =>
      internal.pending?.has(key) ? (internal.pending.get(key) ?? undefined) : rows.get(key)

    const hasEntry = (key: string): boolean => getEntry(key) !== undefined

    const forkDraft = (): AcceptedAgentStatuses => {
      if (internal.pending) {
        return this
      }
      const draft = new AcceptedAgentStatuses(rows, projection, sessionTabIndex, ownerHead)
      const draftReg = getRegisteredStatusHandle(draft)!
      initDraftInternalState(draftReg.internal, internal)
      return draft
    }

    const iterateEntries = function* (): MapIterator<[string, AgentStatusEntry]> {
      const { pending, moved } = internal
      for (const [key, value] of rows) {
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
          if (value && (!rows.has(key) || moved.has(key))) {
            yield [key, value]
          }
        }
      }
    }

    const collectChanges = (): AgentStatusChange[] => {
      const { pending, moved } = internal
      if (!pending || pending.size === 0) {
        return EMPTY_CHANGES
      }
      const changes: AgentStatusChange[] = []
      for (const key of pending.keys()) {
        const previous = rows.get(key)
        const current = getEntry(key)
        if (previous !== current || moved.has(key)) {
          changes.push({ paneKey: key, previous, current })
        }
      }
      return changes
    }

    const hasPending = (): boolean =>
      Boolean(
        internal.pending ||
        internal.operations.length > 0 ||
        internal.moved.size > 0 ||
        internal.refreshes.length > 0
      )

    this.subscribe = (key, listener) => projection.subscribe(`status\0${key}`, listener)
    this.subscribeChanges = (listener) => projection.subscribeChanges(listener)
    this.sharesOwner = (other) => {
      if (!other || typeof other !== 'object') {
        return false
      }
      const otherReg = getRegisteredStatusHandle(other)
      if (otherReg !== undefined) {
        return rows === otherReg.rows
      }
      if (checkingSharesOwner || typeof other.sharesOwner !== 'function') {
        return false
      }
      checkingSharesOwner = true
      try {
        return other.sharesOwner(this)
      } finally {
        checkingSharesOwner = false
      }
    }
    this.get = getEntry
    this.has = hasEntry
    this.replace = (replacements) => {
      const draft = forkDraft()
      const state = getRegisteredStatusHandle(draft)!.internal
      for (const [key, value] of replacements) {
        const prior = draft.get(key)
        if (prior === (value ?? undefined)) {
          continue
        }
        if (value === null && prior) {
          state.count--
        } else if (value !== null && !prior) {
          state.count++
          if (rows.has(key) && state.pending!.has(key)) {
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
    this.refresh = (keys) => {
      // Materialize caller keys before forking so a getter committing this draft still yields a fresh pending handle.
      const ownedKeys = keys.length > 0 ? Array.from(keys) : EMPTY_AGENT_STATUS_REFRESHES
      const draft = forkDraft()
      const state = getRegisteredStatusHandle(draft)!.internal
      state.refreshes = ownedKeys
      state.draftVersion += 1
      return draft
    }
    this.wasMoved = (key) => internal.moved.has(key)
    this.hasSessionTab = (tabId) =>
      sessionTabIndex.hasTab(rows, internal.pending, internal.moved, tabId)
    this.sessionKeysForTab = (tabId) =>
      sessionTabIndex.keysForTab(rows, internal.pending, internal.moved, tabId)
    this.sessionTabIds = () => sessionTabIndex.tabIds(rows, internal.pending)
    this.sessionTabChangesSince = (previous) => {
      const prevReg = getRegisteredStatusHandle(previous)
      if (!prevReg || rows !== prevReg.rows) {
        return null
      }
      const prev = prevReg.internal
      if (internal.pending !== null || prev.pending !== null) {
        return null
      }
      if (
        internal.sessionRevision === prev.sessionRevision &&
        internal.sessionTabCursor === prev.sessionTabCursor
      ) {
        return EMPTY_TAB_CHANGES
      }
      return sessionTabIndex.journal.since(prev.sessionTabCursor)
    }
    this.keysForTab = function* (tabId) {
      const { pending } = internal
      if (!pending || pending.size === 0) {
        for (const key of projection.tabKeys(tabId)) {
          if (rows.has(key)) {
            yield key
          }
        }
        return
      }
      const yielded = new Set<string>()
      for (const key of projection.tabKeys(tabId)) {
        if (hasEntry(key)) {
          yielded.add(key)
          yield key
        }
      }
      const prefix = `${tabId}:`
      for (const key of pending.keys()) {
        if (!yielded.has(key) && key.startsWith(prefix) && hasEntry(key)) {
          yield key
        }
      }
    }
    this.pendingKey = (key) => internal.pending?.has(key) ?? false
    this.replacementsSince = function* (offset) {
      const { operations } = internal
      for (let index = offset; index < operations.length; index++) {
        yield [operations[index][0], operations[index][1]]
      }
    }
    this.stagedKeys = () => (internal.pending ?? EMPTY_PENDING_MAP).keys()
    this.changes = collectChanges
    this.hasPendingChanges = hasPending
    this.prepare = function (this: AcceptedAgentStatuses, base?: AcceptedAgentStatuses) {
      if (!hasPending()) {
        return NOOP_COMMIT
      }
      return prepareAcceptedAgentStatusCommit({
        internal,
        rows,
        sessionTabIndex,
        ownerHead,
        changes: collectChanges(),
        currentTitleRev: this.titleRevision,
        currentSessionRev: this.sessionRevision,
        baseTitleRev: base?.titleRevision ?? 0,
        baseSessionRev: base?.sessionRevision ?? 0
      })
    }
    this.capture = () => {
      const captured = new AcceptedAgentStatuses(new Map(iterateEntries()), projection.capture())
      const capState = getRegisteredStatusHandle(captured)!.internal
      capState.titleRevision = internal.titleRevision
      capState.sessionRevision = internal.sessionRevision
      return captured
    }
    this.entries = iterateEntries
    this.keys = function* (): MapIterator<string> {
      for (const [key] of iterateEntries()) {
        yield key
      }
    }
    this.values = function* (): MapIterator<AgentStatusEntry> {
      for (const [, value] of iterateEntries()) {
        yield value
      }
    }
    this[Symbol.iterator] = iterateEntries
    this.forEach = (callback, thisArg) => {
      for (const [key, value] of iterateEntries()) {
        callback.call(thisArg, value, key, this)
      }
    }
  }
}

export function acceptedAgentStatuses(
  rows: Iterable<readonly [string, AgentStatusEntry]> = []
): AcceptedAgentStatuses {
  return new AcceptedAgentStatuses(new Map(rows))
}
