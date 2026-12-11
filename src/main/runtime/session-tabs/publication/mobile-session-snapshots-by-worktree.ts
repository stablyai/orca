import { KeyedChangeJournal } from '../../../../shared/collections/keyed-change-journal'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { ReverseIndexedMap } from '../../../../shared/collections/reverse-indexed-map'
import { worktreeIdentityKey } from '../../../../shared/worktree/id'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { projectAgentSessionTabsFields } from '../../../../shared/remote-runtime/session-graph/agent-session-tabs-projection'
import {
  mobileSnapshotValueEqual,
  mobileSnapshotVisibleContentUnchanged
} from './mobile-session-snapshot-equality'

function hasAgentSessionTab(tabs: RuntimeMobileSessionTabsSnapshot['tabs']): boolean {
  for (const tab of tabs) {
    if (tab.type === 'agent-session') {
      return true
    }
  }
  return false
}

function agentSessionContentUnchanged(
  previous: RuntimeMobileSessionTabsSnapshot,
  next: RuntimeMobileSessionTabsSnapshot
): boolean {
  if (!hasAgentSessionTab(previous.tabs) && !hasAgentSessionTab(next.tabs)) {
    return true
  }
  const prevProjected = projectAgentSessionTabsFields(previous)
  const nextProjected = projectAgentSessionTabsFields(next)
  return (
    prevProjected.activeGroupId === nextProjected.activeGroupId &&
    prevProjected.activeTabId === nextProjected.activeTabId &&
    prevProjected.activeTabType === nextProjected.activeTabType &&
    mobileSnapshotValueEqual(prevProjected.tabs, nextProjected.tabs) &&
    mobileSnapshotValueEqual(prevProjected.tabGroups ?? null, nextProjected.tabGroups ?? null)
  )
}

function collectSnapshotPtyIds(snapshot: RuntimeMobileSessionTabsSnapshot): Set<string> {
  const ptyIds = new Set<string>()
  for (const tab of snapshot.tabs) {
    if (tab.type !== 'terminal') {
      continue
    }
    if (typeof tab.ptyId === 'string') {
      ptyIds.add(tab.ptyId)
    }
    const layoutPtyId = tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId]
    if (typeof layoutPtyId === 'string') {
      ptyIds.add(layoutPtyId)
    }
  }
  return ptyIds
}

/** The active tab, and the chat it shows, which a chat replacement can change under one tab id.
 *  Undefined while unpublished, so a first publish with no active tab still counts as a change. */
function activeTabKey(
  snapshot: RuntimeMobileSessionTabsSnapshot | undefined
): string | null | undefined {
  if (!snapshot) {
    return undefined
  }
  if (!snapshot.activeTabId) {
    return null
  }
  const active = snapshot.tabs.find((tab) => tab.id === snapshot.activeTabId)
  return active?.type === 'agent-session'
    ? `${snapshot.activeTabId}\0${active.sessionId}`
    : snapshot.activeTabId
}

const EMPTY_WORKTREE_ID_SET: ReadonlySet<string> = new Set()

/** Indexes PTYs inside the map's own writes so PTY title/output fanout never scans the fleet. */
export class MobileSessionSnapshotsByWorktree extends ReverseIndexedMap<
  string,
  RuntimeMobileSessionTabsSnapshot,
  string
> {
  constructor() {
    // Version-only bumps reuse the tabs array, so the indexed PTYs cannot have changed.
    super(collectSnapshotPtyIds, (previous, next) => previous.tabs === next.tabs)
  }

  // Status-only changes owe one version bump, paid when a client frame is next built.
  private readonly owedVersions = new Set<string>()
  // A fresh mark per owe stands in for the stored object, so queued frames see the newer status as a change.
  private readonly deliveryMarks = new Map<string, unknown>()
  // Monotonic per-worktree revisions bumped only when stored content changes (never on version-only status bumps).
  private readonly contentRevisions = new Map<string, number>()
  private readonly agentSessionRevisions = new Map<string, number>()
  private readonly keysByIdentity = new Map<string, Set<string>>()
  private deliveryMarkSequence = 0
  private payingWorktreeId: string | null = null
  private readonly changes = new KeyedChangeJournal()
  private readonly activeTabListeners = new Set<() => void>()

  /** Runs after a workspace's active tab, or the chat it shows, changes or goes away. */
  onActiveTabChanged(listener: () => void): () => void {
    this.activeTabListeners.add(listener)
    return () => {
      this.activeTabListeners.delete(listener)
    }
  }

  private notifyActiveTabChanged(): void {
    for (const listener of this.activeTabListeners) {
      listener()
    }
  }

  get changeCursor(): number {
    return this.changes.cursor()
  }

  changedWorktreesSince(cursor: number): ReadonlySet<string> | null {
    return this.changes.since(cursor)
  }

  worktreeIdsForPty(ptyId: string): ReadonlySet<string> {
    return this.keysFor(ptyId)
  }

  worktreeIdsForIdentity(worktreeId: string): ReadonlySet<string> {
    return this.keysByIdentity.get(worktreeIdentityKey(worktreeId)) ?? EMPTY_WORKTREE_ID_SET
  }

  contentRevision(worktreeId: string, scope?: 'agent-sessions'): number {
    return (
      (scope === 'agent-sessions'
        ? this.agentSessionRevisions.get(worktreeId)
        : this.contentRevisions.get(worktreeId)) ?? 0
    )
  }

  /** Returns the revision only when the stored snapshot still matches the exact (epoch, version) identity. */
  contentRevisionForSnapshot(
    worktreeId: string,
    publicationEpoch: string,
    snapshotVersion: number,
    scope?: 'agent-sessions'
  ): number | undefined {
    const current = this.get(worktreeId)
    if (
      !current ||
      current.publicationEpoch !== publicationEpoch ||
      current.snapshotVersion !== snapshotVersion
    ) {
      return undefined
    }
    return this.contentRevision(worktreeId, scope)
  }

  oweVersion(worktreeId: string): void {
    this.owedVersions.add(worktreeId)
    this.deliveryMarks.set(worktreeId, ++this.deliveryMarkSequence)
  }

  /** A change no listener reads: owe the bump but pin the current source, or a queued frame would drop unreplaced. */
  oweUnpublishedVersion(worktreeId: string): void {
    this.owedVersions.add(worktreeId)
    if (!this.deliveryMarks.has(worktreeId)) {
      // Paying keeps marks, so this survives until a real change replaces the snapshot.
      this.deliveryMarks.set(worktreeId, this.get(worktreeId))
    }
  }

  /** Runs pay only when a bump is owed; paying only catches the version up, so it keeps the delivery mark. */
  payOwedVersion<T>(worktreeId: string, pay: () => T): T | undefined {
    if (!this.owedVersions.delete(worktreeId)) {
      return undefined
    }
    this.payingWorktreeId = worktreeId
    try {
      return pay()
    } finally {
      this.payingWorktreeId = null
    }
  }

  hasOwedVersion(worktreeId: string): boolean {
    return this.owedVersions.has(worktreeId)
  }

  /** Changes exactly when the stored snapshot or its owed status changes, so queued frames can tell they are stale. */
  deliverySource(worktreeId: string): unknown {
    return this.deliveryMarks.get(worktreeId) ?? this.get(worktreeId)
  }

  override set(key: string, value: RuntimeMobileSessionTabsSnapshot): this {
    const previous = super.get(key)
    const activeTabChanged =
      this.activeTabListeners.size > 0 && activeTabKey(previous) !== activeTabKey(value)
    if (this.payingWorktreeId !== key) {
      this.deliveryMarks.delete(key)
      if (!previous || value.snapshotVersion > previous.snapshotVersion) {
        this.owedVersions.delete(key)
      }
      const sameStructureRefs =
        previous !== undefined &&
        previous.tabs === value.tabs &&
        previous.tabGroups === value.tabGroups &&
        previous.activeTabId === value.activeTabId &&
        previous.activeGroupId === value.activeGroupId &&
        previous.activeTabType === value.activeTabType &&
        previous.tabGroupLayout === value.tabGroupLayout &&
        previous.publicationEpoch === value.publicationEpoch
      if (
        !sameStructureRefs &&
        (!previous ||
          previous.publicationEpoch !== value.publicationEpoch ||
          !mobileSnapshotVisibleContentUnchanged(previous, value))
      ) {
        this.contentRevisions.set(key, (this.contentRevisions.get(key) ?? 0) + 1)
        if (
          !previous ||
          previous.publicationEpoch !== value.publicationEpoch ||
          !agentSessionContentUnchanged(previous, value)
        ) {
          this.agentSessionRevisions.set(key, (this.agentSessionRevisions.get(key) ?? 0) + 1)
        }
      }
    }
    if (previous === undefined) {
      const identity = worktreeIdentityKey(key)
      let ids = this.keysByIdentity.get(identity)
      if (!ids) {
        ids = new Set()
        this.keysByIdentity.set(identity, ids)
      }
      ids.add(key)
    }
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      this.changes.publish(new Set([key]))
    }
    super.set(key, value)
    if (activeTabChanged) {
      this.notifyActiveTabChanged()
    }
    return this
  }

  override delete(key: string): boolean {
    this.owedVersions.delete(key)
    this.deliveryMarks.delete(key)
    this.contentRevisions.delete(key)
    this.agentSessionRevisions.delete(key)
    const deleted = super.delete(key)
    if (deleted) {
      if (ORCA_LAYOUT_OWNER_IS_MAIN) {
        this.changes.publish(new Set([key]))
      }
      const identity = worktreeIdentityKey(key)
      const ids = this.keysByIdentity.get(identity)
      if (ids) {
        ids.delete(key)
        if (ids.size === 0) {
          this.keysByIdentity.delete(identity)
        }
      }
      this.notifyActiveTabChanged()
    }
    return deleted
  }

  override clear(): void {
    if (ORCA_LAYOUT_OWNER_IS_MAIN && this.size > 0) {
      this.changes.publish(null)
    }
    this.owedVersions.clear()
    this.deliveryMarks.clear()
    this.contentRevisions.clear()
    this.agentSessionRevisions.clear()
    this.keysByIdentity.clear()
    const hadSnapshots = this.size > 0
    super.clear()
    if (hadSnapshots) {
      this.notifyActiveTabChanged()
    }
  }
}
