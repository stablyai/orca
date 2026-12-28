import { KeyedChangeJournal } from '../../../../shared/collections/keyed-change-journal'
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

const EMPTY_WORKTREE_ID_SET: ReadonlySet<string> = new Set()

function activeGroupTabId(snapshot: RuntimeMobileSessionTabsSnapshot): string | null | undefined {
  return snapshot.tabGroups?.find((group) => group.id === snapshot.activeGroupId)?.activeTabId
}

/** Whether the tab in front or the focused pane may differ. A focused pane has its own surface id,
 *  so `activeTabId` covers it. Cheap checks first, as `set` is hot. */
function selectionMayDiffer(
  previous: RuntimeMobileSessionTabsSnapshot | undefined,
  next: RuntimeMobileSessionTabsSnapshot
): boolean {
  return (
    previous === undefined ||
    previous.activeTabId !== next.activeTabId ||
    previous.activeTabType !== next.activeTabType ||
    previous.activeGroupId !== next.activeGroupId ||
    (previous.tabGroups !== next.tabGroups && activeGroupTabId(previous) !== activeGroupTabId(next))
  )
}

type SnapshotVersionBumpFieldRole = 'version' | 'content'

/** Exhaustive field table so adding any snapshot field fails typecheck until classified here. */
const SNAPSHOT_VERSION_BUMP_FIELD_ROLES = {
  snapshotVersion: 'version',
  worktree: 'content',
  worktreeInstanceId: 'content',
  publicationEpoch: 'content',
  activeGroupId: 'content',
  activeTabId: 'content',
  activeTabType: 'content',
  tabGroups: 'content',
  tabGroupLayout: 'content',
  retiredTerminalSurfaces: 'content',
  closedTerminalSurfaces: 'content',
  lastTerminalTabIds: 'content',
  browserPageInventory: 'content',
  tabs: 'content'
} as const satisfies Record<keyof RuntimeMobileSessionTabsSnapshot, SnapshotVersionBumpFieldRole>

function isSnapshotFieldKey(key: string): key is keyof RuntimeMobileSessionTabsSnapshot {
  return Object.hasOwn(SNAPSHOT_VERSION_BUMP_FIELD_ROLES, key)
}

const SNAPSHOT_CONTENT_FIELDS: readonly (keyof RuntimeMobileSessionTabsSnapshot)[] = Object.entries(
  SNAPSHOT_VERSION_BUMP_FIELD_ROLES
).flatMap(([field, role]) => (role === 'content' && isSnapshotFieldKey(field) ? [field] : []))

export function isVersionOnlySnapshotBump(
  previous: RuntimeMobileSessionTabsSnapshot | undefined,
  next: RuntimeMobileSessionTabsSnapshot
): boolean {
  if (previous === undefined) {
    return false
  }
  for (let i = 0; i < SNAPSHOT_CONTENT_FIELDS.length; i++) {
    const field = SNAPSHOT_CONTENT_FIELDS[i]!
    if (previous[field] !== next[field]) {
      return false
    }
  }
  return true
}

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
  private readonly changes = new KeyedChangeJournal(64)
  private readonly contentChanges = new KeyedChangeJournal(64)
  private readonly selectionListeners = new Set<(worktreeId: string) => void>()

  /** Calls `listener` after a write that may have moved a workspace's tab in front or focused
   *  pane, or removed its list. Listeners must be cheap; they run inside every such write. */
  onSelectionChanged(listener: (worktreeId: string) => void): () => void {
    this.selectionListeners.add(listener)
    return () => {
      this.selectionListeners.delete(listener)
    }
  }

  private notifySelectionChanged(worktreeId: string): void {
    for (const listener of this.selectionListeners) {
      listener(worktreeId)
    }
  }

  get changeCursor(): number {
    return this.changes.cursor()
  }

  changedWorktreesSince(cursor: number): ReadonlySet<string> | null {
    return this.changes.since(cursor)
  }

  /** Cursor for structural/content writes only; version-only bumps do not advance or overflow it. */
  get contentChangeCursor(): number {
    return this.contentChanges.cursor()
  }

  changedContentWorktreesSince(cursor: number): ReadonlySet<string> | null {
    return this.contentChanges.since(cursor)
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
    const sameStructureRefs =
      previous !== undefined &&
      previous.tabs === value.tabs &&
      previous.tabGroups === value.tabGroups &&
      previous.activeTabId === value.activeTabId &&
      previous.activeGroupId === value.activeGroupId &&
      previous.activeTabType === value.activeTabType &&
      previous.tabGroupLayout === value.tabGroupLayout &&
      previous.publicationEpoch === value.publicationEpoch
    const isVersionOnlyBump = isVersionOnlySnapshotBump(previous, value)
    if (this.payingWorktreeId !== key) {
      this.deliveryMarks.delete(key)
      if (!previous || value.snapshotVersion > previous.snapshotVersion) {
        this.owedVersions.delete(key)
      }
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

    const changed = new Set([key])
    this.changes.publish(changed)
    if (!isVersionOnlyBump) {
      this.contentChanges.publish(changed)
    }

    super.set(key, value)
    if (this.selectionListeners.size > 0 && selectionMayDiffer(previous, value)) {
      this.notifySelectionChanged(key)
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
      const removed = new Set([key])
      this.changes.publish(removed)
      this.contentChanges.publish(removed)

      const identity = worktreeIdentityKey(key)
      const ids = this.keysByIdentity.get(identity)
      if (ids) {
        ids.delete(key)
        if (ids.size === 0) {
          this.keysByIdentity.delete(identity)
        }
      }
      this.notifySelectionChanged(key)
    }
    return deleted
  }

  override clear(): void {
    const cleared = this.selectionListeners.size > 0 ? [...this.keys()] : []
    if (this.size > 0) {
      this.changes.publish(null)
      this.contentChanges.publish(null)
    }
    this.owedVersions.clear()
    this.deliveryMarks.clear()
    this.contentRevisions.clear()
    this.agentSessionRevisions.clear()
    this.keysByIdentity.clear()
    super.clear()
    for (const key of cleared) {
      this.notifySelectionChanged(key)
    }
  }
}
