import { isAiVaultTitleAgent } from '../../../../../../shared/ai-vault/contracts/ai-vault-session-title'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { KeyedChangeJournal } from '../../../../../../shared/collections/keyed-change-journal'
import { structuralValuesEqualIgnoringUndefined as equal } from '../../../../../../shared/collections/structural-value-equality'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { AgentStatusChange } from '../contracts/agent-status-contract'

const EMPTY_KEYS: readonly string[] = []

export const EMPTY_AGENT_STATUS_REFRESHES: readonly string[] = []

export type AcceptedAgentStatusInternalState = {
  titleRevision: number
  sessionRevision: number
  commitSeq: number
  draftVersion: number
  sessionTabCursor: number
  pending: Map<string, AgentStatusEntry | null> | null
  operations: (readonly [string, AgentStatusEntry | null])[]
  moved: Set<string>
  refreshes: readonly string[]
  count: number
}

export function createAcceptedAgentStatusInternalState(
  count: number,
  sessionTabCursor: number
): AcceptedAgentStatusInternalState {
  return {
    titleRevision: 0,
    sessionRevision: 0,
    commitSeq: 0,
    draftVersion: 0,
    sessionTabCursor,
    pending: null,
    operations: [],
    moved: new Set(),
    refreshes: EMPTY_AGENT_STATUS_REFRESHES,
    count
  }
}

export function initDraftInternalState(
  dst: AcceptedAgentStatusInternalState,
  src: AcceptedAgentStatusInternalState
): void {
  dst.titleRevision = src.titleRevision
  dst.sessionRevision = src.sessionRevision
  dst.commitSeq = src.commitSeq
  dst.sessionTabCursor = src.sessionTabCursor
  dst.pending = new Map()
}

export function sessionTabIdOf(entry: Pick<AgentStatusEntry, 'paneKey' | 'tabId'>): string | null {
  return entry.tabId?.trim() || parsePaneKey(entry.paneKey)?.tabId || null
}

function sessionFact(entry: AgentStatusEntry | undefined) {
  return entry?.providerSession?.id
    ? [entry.agentType, entry.paneKey, entry.tabId, entry.worktreeId, entry.providerSession]
    : undefined
}

export function collectSessionRevisionChanges(
  changes: readonly AgentStatusChange[],
  moved: ReadonlySet<string>
): { titleChanged: boolean; sessionChanged: boolean; changedTabs: Set<string> | null } {
  let titleChanged = false
  let sessionChanged = false
  let changedTabs: Set<string> | null = null
  // A moved key changes iteration order, which picks between equal-priority panes of one tab.
  for (const change of changes) {
    const prevSession = sessionFact(change.previous)
    const nextSession = sessionFact(change.current)
    const wasMoved = moved.has(change.paneKey)
    if (equal(prevSession, nextSession) && !(wasMoved && nextSession !== undefined)) {
      continue
    }
    sessionChanged = true
    if (!titleChanged) {
      const prevTitle =
        change.previous && isAiVaultTitleAgent(change.previous.agentType) ? prevSession : undefined
      const nextTitle =
        change.current && isAiVaultTitleAgent(change.current.agentType) ? nextSession : undefined
      if (!equal(prevTitle, nextTitle) || (wasMoved && nextTitle !== undefined)) {
        titleChanged = true
      }
    }
    changedTabs ??= new Set()
    const prevTab = prevSession ? sessionTabIdOf(change.previous!) : null
    if (prevTab) {
      changedTabs.add(prevTab)
    }
    const nextTab = nextSession ? sessionTabIdOf(change.current!) : null
    if (nextTab) {
      changedTabs.add(nextTab)
    }
  }
  return { titleChanged, sessionChanged, changedTabs }
}

/** Lazy per-tab index of live status rows carrying a provider session, kept in Map order. */
export class AcceptedAgentStatusSessionTabIndex {
  private built = false
  private readonly keysByTab = new Map<string, Set<string>>()
  private readonly orderedKeysByTab = new Map<string, readonly string[]>()
  private readonly tabByKey = new Map<string, string>()
  private readonly rankByKey = new Map<string, number>()
  private nextRank = 0
  readonly journal = new KeyedChangeJournal()

  private detachKey(key: string): void {
    const prevTabId = this.tabByKey.get(key)
    if (!prevTabId) {
      return
    }
    this.tabByKey.delete(key)
    this.orderedKeysByTab.delete(prevTabId)
    const bucket = this.keysByTab.get(prevTabId)
    if (!bucket) {
      return
    }
    bucket.delete(key)
    if (bucket.size === 0) {
      this.keysByTab.delete(prevTabId)
    }
  }

  private attachKey(key: string, tabId: string): void {
    this.tabByKey.set(key, tabId)
    this.orderedKeysByTab.delete(tabId)
    let bucket = this.keysByTab.get(tabId)
    if (!bucket) {
      bucket = new Set()
      this.keysByTab.set(tabId, bucket)
    }
    bucket.add(key)
  }

  private ensureBuilt(rows: ReadonlyMap<string, AgentStatusEntry>): void {
    if (this.built) {
      return
    }
    this.built = true
    this.keysByTab.clear()
    this.orderedKeysByTab.clear()
    this.tabByKey.clear()
    this.rankByKey.clear()
    this.nextRank = 0
    for (const [key, entry] of rows) {
      this.rankByKey.set(key, this.nextRank++)
      if (!entry.providerSession?.id) {
        continue
      }
      const tabId = sessionTabIdOf(entry)
      if (tabId) {
        this.attachKey(key, tabId)
      }
    }
  }

  applyOperation(
    key: string,
    value: AgentStatusEntry | null,
    precomputedTabId?: string | null
  ): void {
    if (!this.built) {
      return
    }
    if (value === null) {
      this.rankByKey.delete(key)
      this.detachKey(key)
      return
    }
    if (!this.rankByKey.has(key)) {
      this.rankByKey.set(key, this.nextRank++)
    }
    const nextTabId =
      precomputedTabId !== undefined
        ? precomputedTabId
        : value.providerSession?.id
          ? sessionTabIdOf(value)
          : null
    const prevTabId = this.tabByKey.get(key)
    if (prevTabId === nextTabId) {
      return
    }
    if (prevTabId) {
      this.detachKey(key)
    }
    if (nextTabId) {
      this.attachKey(key, nextTabId)
    }
  }

  hasTab(
    rows: ReadonlyMap<string, AgentStatusEntry>,
    pending: ReadonlyMap<string, AgentStatusEntry | null> | null,
    moved: ReadonlySet<string>,
    tabId: string
  ): boolean {
    this.ensureBuilt(rows)
    if (!pending || pending.size === 0) {
      return this.keysByTab.has(tabId)
    }
    const bucket = this.keysByTab.get(tabId)
    if (bucket) {
      for (const key of bucket) {
        if (!moved.has(key) && !pending.has(key)) {
          return true
        }
      }
    }
    for (const value of pending.values()) {
      if (value?.providerSession?.id && sessionTabIdOf(value) === tabId) {
        return true
      }
    }
    return false
  }

  keysForTab(
    rows: ReadonlyMap<string, AgentStatusEntry>,
    pending: ReadonlyMap<string, AgentStatusEntry | null> | null,
    moved: ReadonlySet<string>,
    tabId: string
  ): Iterable<string> {
    this.ensureBuilt(rows)
    if (!pending || pending.size === 0) {
      const bucket = this.keysByTab.get(tabId)
      if (!bucket || bucket.size === 0) {
        return EMPTY_KEYS
      }
      if (bucket.size === 1) {
        return bucket
      }
      let ordered = this.orderedKeysByTab.get(tabId)
      if (!ordered) {
        ordered = [...bucket].sort((a, b) => this.rankByKey.get(a)! - this.rankByKey.get(b)!)
        this.orderedKeysByTab.set(tabId, ordered)
      }
      return ordered
    }
    const base: string[] = []
    for (const key of this.keysByTab.get(tabId) ?? []) {
      if (!moved.has(key) && !pending.has(key)) {
        base.push(key)
      }
    }
    const appended: string[] = []
    for (const [key, value] of pending) {
      if (!value?.providerSession?.id || sessionTabIdOf(value) !== tabId) {
        continue
      }
      if (rows.has(key) && !moved.has(key)) {
        base.push(key)
      } else {
        appended.push(key)
      }
    }
    if (base.length > 1) {
      base.sort((a, b) => this.rankByKey.get(a)! - this.rankByKey.get(b)!)
    }
    return appended.length === 0 ? base : [...base, ...appended]
  }

  tabIds(
    rows: ReadonlyMap<string, AgentStatusEntry>,
    pending: ReadonlyMap<string, AgentStatusEntry | null> | null
  ): Iterable<string> {
    this.ensureBuilt(rows)
    if (!pending || pending.size === 0) {
      return this.keysByTab.keys()
    }
    const ids = new Set(this.keysByTab.keys())
    for (const value of pending.values()) {
      if (!value?.providerSession?.id) {
        continue
      }
      const tabId = sessionTabIdOf(value)
      if (tabId) {
        ids.add(tabId)
      }
    }
    return ids
  }
}
