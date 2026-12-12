import { AgentStatusProjection } from '../projection/agent-status-projection'
import type { AgentStatusChange } from '../contracts/agent-status-contract'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { AcceptedAgentStatusSessionTabIndex } from './accepted-agent-status-session-tab-index'
import {
  createAcceptedAgentStatusInternalState,
  EMPTY_AGENT_STATUS_REFRESHES,
  getRegisteredStatusHandle,
  initDraftInternalState,
  NOOP_STATUS_COMMIT,
  prepareAcceptedAgentStatusCommit,
  registerAcceptedAgentStatusHandle,
  type AcceptedAgentStatusOwnerHead
} from './accepted-agent-status-commit'
import {
  collectStatusChanges,
  computeSessionTabChangesSince,
  iterateStatusEntries,
  iterateStatusKeysForTab
} from './accepted-agent-status-queries'

export type AgentStatusReplacement = readonly [string, AgentStatusEntry | null]

const EMPTY_PENDING_MAP = new Map<string, AgentStatusEntry | null>()
const MAX_SHARES_OWNER_DEPTH = 16

const accessor = <T>(get: () => T, enumerable = false): PropertyDescriptor => ({
  get,
  enumerable,
  configurable: true
})

const readonlyAccessor = <T>(value: T, enumerable = false): PropertyDescriptor => ({
  get: () => value,
  enumerable,
  configurable: true
})

/** Live read handle; capture() is the explicit historical-snapshot boundary. Records are immutable. */
export class AcceptedAgentStatuses implements ReadonlyMap<string, AgentStatusEntry> {
  declare readonly projection: AgentStatusProjection
  declare readonly titleRevision: number
  /** Like titleRevision, but over every agent's session identity (the saved terminal names read it). */
  declare readonly sessionRevision: number
  declare readonly commitSeq: number
  declare readonly draftVersion: number
  declare readonly refreshKeys: readonly string[]
  declare readonly size: number
  declare readonly replacementCount: number

  declare readonly subscribe: (key: string, listener: () => void) => () => void
  declare readonly subscribeChanges: (
    listener: (keys: ReadonlySet<string> | null) => void
  ) => () => void
  declare readonly sharesOwner: (other: AcceptedAgentStatuses) => boolean
  declare readonly get: (key: string) => AgentStatusEntry | undefined
  declare readonly has: (key: string) => boolean
  declare readonly replace: (
    replacements: Iterable<AgentStatusReplacement>
  ) => AcceptedAgentStatuses
  declare readonly refresh: (keys: readonly string[]) => AcceptedAgentStatuses
  declare readonly wasMoved: (key: string) => boolean
  declare readonly hasSessionTab: (tabId: string) => boolean
  declare readonly sessionKeysForTab: (tabId: string) => Iterable<string>
  declare readonly sessionTabIds: () => Iterable<string>
  declare readonly sessionTabChangesSince: (
    previous: AcceptedAgentStatuses
  ) => ReadonlySet<string> | null
  declare readonly keysForTab: (tabId: string) => IterableIterator<string>
  declare readonly pendingKey: (key: string) => boolean
  declare readonly replacementsSince: (offset: number) => IterableIterator<AgentStatusReplacement>
  declare readonly stagedKeys: () => IterableIterator<string>
  declare readonly changes: () => AgentStatusChange[]
  declare readonly hasPendingChanges: () => boolean
  declare readonly prepare: (base?: AcceptedAgentStatuses) => () => void
  declare readonly capture: () => AcceptedAgentStatuses
  declare readonly entries: () => MapIterator<[string, AgentStatusEntry]>
  declare readonly keys: () => MapIterator<string>
  declare readonly values: () => MapIterator<AgentStatusEntry>
  declare readonly [Symbol.iterator]: () => MapIterator<[string, AgentStatusEntry]>
  declare readonly forEach: (
    callback: (
      value: AgentStatusEntry,
      key: string,
      map: ReadonlyMap<string, AgentStatusEntry>
    ) => void,
    thisArg?: unknown
  ) => void

  get [Symbol.toStringTag](): string {
    return 'AcceptedAgentStatuses'
  }

  constructor(
    rows = new Map<string, AgentStatusEntry>(),
    projection = new AgentStatusProjection(),
    sessionTabIndex = new AcceptedAgentStatusSessionTabIndex(),
    ownerHead: AcceptedAgentStatusOwnerHead = { titleRevision: 0, sessionRevision: 0, commitSeq: 0 }
  ) {
    // Keep mutable state in lexical closures and expose own members via accessors so Object.freeze never breaks forwarding Proxies.
    const internal = createAcceptedAgentStatusInternalState(
      rows.size,
      sessionTabIndex.journal.cursor()
    )
    const activeOwnerChecks = new Map<object, number>()
    registerAcceptedAgentStatusHandle(this, internal, rows)

    const getEntry = (key: string): AgentStatusEntry | undefined =>
      internal.pending?.has(key) ? (internal.pending.get(key) ?? undefined) : rows.get(key)

    const forkDraft = (): AcceptedAgentStatuses => {
      if (internal.pending) {
        return this
      }
      const draft = new AcceptedAgentStatuses(rows, projection, sessionTabIndex, ownerHead)
      initDraftInternalState(getRegisteredStatusHandle(draft)!.internal, internal)
      return draft
    }

    const iterateEntries = (): MapIterator<[string, AgentStatusEntry]> =>
      iterateStatusEntries(rows, internal)

    const hasPending = (): boolean =>
      Boolean(
        internal.pending ||
        internal.operations.length > 0 ||
        internal.moved.size > 0 ||
        internal.refreshes.length > 0
      )

    const sharesOwner = (other: AcceptedAgentStatuses): boolean => {
      if (!other || typeof other !== 'object') {
        return false
      }
      const otherReg = getRegisteredStatusHandle(other)
      if (otherReg !== undefined) {
        return rows === otherReg.rows
      }
      const depth = activeOwnerChecks.get(other) ?? 0
      if (depth >= MAX_SHARES_OWNER_DEPTH) {
        return false
      }
      activeOwnerChecks.set(other, depth + 1)
      try {
        const otherSharesOwner = other.sharesOwner
        if (typeof otherSharesOwner !== 'function') {
          return false
        }
        return Reflect.apply(otherSharesOwner, other, [this])
      } finally {
        if (depth === 0) {
          activeOwnerChecks.delete(other)
        } else {
          activeOwnerChecks.set(other, depth)
        }
      }
    }

    const replace = (replacements: Iterable<AgentStatusReplacement>): AcceptedAgentStatuses => {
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

    const refresh = (keys: readonly string[]): AcceptedAgentStatuses => {
      // Materialize caller keys before forking so a getter committing this draft still yields a fresh pending handle.
      const ownedKeys = keys.length > 0 ? Array.from(keys) : EMPTY_AGENT_STATUS_REFRESHES
      const draft = forkDraft()
      const state = getRegisteredStatusHandle(draft)!.internal
      state.refreshes = ownedKeys
      state.draftVersion += 1
      return draft
    }

    const prepare = function (
      this: AcceptedAgentStatuses,
      base?: AcceptedAgentStatuses
    ): () => void {
      if (!hasPending()) {
        return NOOP_STATUS_COMMIT
      }
      const currentTitleRev = this.titleRevision
      const currentSessionRev = this.sessionRevision
      const baseTitleRev = base?.titleRevision ?? 0
      const baseSessionRev = base?.sessionRevision ?? 0
      const preparedVersion = internal.draftVersion
      return prepareAcceptedAgentStatusCommit({
        internal,
        rows,
        sessionTabIndex,
        ownerHead,
        preparedVersion,
        changes: collectStatusChanges(rows, internal),
        currentTitleRev,
        currentSessionRev,
        baseTitleRev,
        baseSessionRev
      })
    }

    const capture = (): AcceptedAgentStatuses => {
      const captured = new AcceptedAgentStatuses(new Map(iterateEntries()), projection.capture())
      const capState = getRegisteredStatusHandle(captured)!.internal
      capState.titleRevision = internal.titleRevision
      capState.sessionRevision = internal.sessionRevision
      return captured
    }

    Object.defineProperties(this, {
      projection: readonlyAccessor(projection, true),
      titleRevision: accessor(() => internal.titleRevision, true),
      sessionRevision: accessor(() => internal.sessionRevision, true),
      commitSeq: accessor(() => internal.commitSeq, true),
      draftVersion: accessor(() => internal.draftVersion, true),
      refreshKeys: accessor(() => internal.refreshes, true),
      size: accessor(() => (internal.pending ? internal.count : rows.size), true),
      replacementCount: accessor(() => internal.operations.length, true),
      subscribe: readonlyAccessor((key: string, listener: () => void) =>
        projection.subscribe(`status\0${key}`, listener)
      ),
      subscribeChanges: readonlyAccessor((listener: (keys: ReadonlySet<string> | null) => void) =>
        projection.subscribeChanges(listener)
      ),
      sharesOwner: readonlyAccessor(sharesOwner),
      get: readonlyAccessor(getEntry),
      has: readonlyAccessor((key: string) => getEntry(key) !== undefined),
      replace: readonlyAccessor(replace),
      refresh: readonlyAccessor(refresh),
      wasMoved: readonlyAccessor((key: string) => internal.moved.has(key)),
      hasSessionTab: readonlyAccessor((tabId: string) =>
        sessionTabIndex.hasTab(rows, internal.pending, internal.moved, tabId)
      ),
      sessionKeysForTab: readonlyAccessor((tabId: string) =>
        sessionTabIndex.keysForTab(rows, internal.pending, internal.moved, tabId)
      ),
      sessionTabIds: readonlyAccessor(() => sessionTabIndex.tabIds(rows, internal.pending)),
      sessionTabChangesSince: readonlyAccessor((previous: AcceptedAgentStatuses) =>
        computeSessionTabChangesSince(rows, internal, sessionTabIndex, previous)
      ),
      keysForTab: readonlyAccessor((tabId: string) =>
        iterateStatusKeysForTab(rows, internal, projection, tabId)
      ),
      pendingKey: readonlyAccessor((key: string) => internal.pending?.has(key) ?? false),
      replacementsSince: readonlyAccessor(function* (offset: number) {
        const { operations } = internal
        for (let index = offset; index < operations.length; index++) {
          yield [operations[index][0], operations[index][1]] as const
        }
      }),
      stagedKeys: readonlyAccessor(() => (internal.pending ?? EMPTY_PENDING_MAP).keys()),
      changes: readonlyAccessor(() => collectStatusChanges(rows, internal)),
      hasPendingChanges: readonlyAccessor(hasPending),
      prepare: readonlyAccessor(prepare),
      capture: readonlyAccessor(capture),
      entries: readonlyAccessor(iterateEntries),
      keys: readonlyAccessor(function* (): MapIterator<string> {
        for (const [key] of iterateEntries()) {
          yield key
        }
      }),
      values: readonlyAccessor(function* (): MapIterator<AgentStatusEntry> {
        for (const [, value] of iterateEntries()) {
          yield value
        }
      }),
      [Symbol.iterator]: readonlyAccessor(iterateEntries),
      forEach: readonlyAccessor(function (
        this: AcceptedAgentStatuses,
        callback: (
          value: AgentStatusEntry,
          key: string,
          map: ReadonlyMap<string, AgentStatusEntry>
        ) => void,
        thisArg?: unknown
      ) {
        for (const [key, value] of iterateEntries()) {
          callback.call(thisArg, value, key, this)
        }
      })
    })
  }
}

export function acceptedAgentStatuses(
  rows: Iterable<readonly [string, AgentStatusEntry]> = []
): AcceptedAgentStatuses {
  return new AcceptedAgentStatuses(new Map(rows))
}
