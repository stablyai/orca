import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeNativeChatLaunchDraftResolution
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'

type DraftResolutionTombstone = RuntimeNativeChatLaunchDraftResolution & { worktreeId: string }

type RuntimeNativeChatDraftResolutionsDeps = {
  resolveOwner: (handle: string) => { tabId: string; worktreeId: string } | null
  listMobileSnapshots: () => Iterable<[string, RuntimeMobileSessionTabsSnapshot]>
  setMobileSnapshot: (worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot) => void
  scheduleMobileSnapshot: (worktreeId: string) => void
  notifyResolved: (
    tabId: string,
    resolution: { text: string; createdAt: number },
    event: RuntimeClientEvent
  ) => void
}

const MAX_TOMBSTONES = 200

export class RuntimeNativeChatDraftResolutions {
  private readonly byTabId = new Map<string, DraftResolutionTombstone>()

  constructor(private readonly deps: RuntimeNativeChatDraftResolutionsDeps) {}

  snapshot(): Extract<RuntimeClientEvent, { type: 'nativeChatLaunchDraftResolved' }>[] {
    return [...this.byTabId.values()]
      .sort((a, b) => a.tabId.localeCompare(b.tabId))
      .map(({ tabId, text, createdAt }) => ({
        type: 'nativeChatLaunchDraftResolved',
        tabId,
        text,
        createdAt
      }))
  }

  notify(handle: string, resolution: { text: string; createdAt: number }): void {
    const owner = this.deps.resolveOwner(handle)
    if (!owner) {
      return
    }
    const tombstone = { ...owner, ...resolution }
    this.byTabId.delete(owner.tabId)
    this.byTabId.set(owner.tabId, tombstone)
    while (this.byTabId.size > MAX_TOMBSTONES) {
      const oldestTabId = this.byTabId.keys().next().value
      if (typeof oldestTabId !== 'string') {
        break
      }
      this.byTabId.delete(oldestTabId)
    }
    this.retireFromMobileSnapshot(tombstone)
    this.deps.notifyResolved(owner.tabId, resolution, {
      type: 'nativeChatLaunchDraftResolved',
      tabId: owner.tabId,
      ...resolution
    })
  }

  hasAny(): boolean {
    return this.byTabId.size > 0
  }

  applyFence(snapshot: RuntimeMobileSessionTabsSnapshot): RuntimeMobileSessionTabsSnapshot {
    if (this.byTabId.size === 0) {
      return snapshot
    }
    let changed = false
    const tabs = snapshot.tabs.map((tab) => {
      if (tab.type !== 'terminal') {
        return tab
      }
      const resolution = this.byTabId.get(tab.parentTabId)
      if (
        !resolution ||
        !worktreeIdsEqual(snapshot.worktree, resolution.worktreeId) ||
        tab.launchDraft !== resolution.text ||
        tab.launchDraftCreatedAt !== resolution.createdAt
      ) {
        return tab
      }
      changed = true
      const next = { ...tab }
      delete next.launchDraft
      delete next.launchDraftCreatedAt
      return next
    })
    return changed ? { ...snapshot, tabs } : snapshot
  }

  reconcile(snapshot: RuntimeMobileSessionTabsSnapshot): void {
    if (this.byTabId.size === 0) {
      return
    }
    for (const [tabId, resolution] of this.byTabId) {
      if (!worktreeIdsEqual(snapshot.worktree, resolution.worktreeId)) {
        continue
      }
      const surfaces = snapshot.tabs.filter(
        (tab): tab is RuntimeMobileSessionTerminalTab =>
          tab.type === 'terminal' && tab.parentTabId === tabId
      )
      if (
        surfaces.length === 0 ||
        !surfaces.some(
          (tab) =>
            tab.launchDraft === resolution.text && tab.launchDraftCreatedAt === resolution.createdAt
        )
      ) {
        this.byTabId.delete(tabId)
      }
    }
  }

  private retireFromMobileSnapshot(resolution: DraftResolutionTombstone): void {
    for (const [worktreeId, snapshot] of this.deps.listMobileSnapshots()) {
      if (!worktreeIdsEqual(worktreeId, resolution.worktreeId)) {
        continue
      }
      const next = this.applyFence(snapshot)
      if (next === snapshot) {
        return
      }
      this.deps.setMobileSnapshot(worktreeId, {
        ...next,
        snapshotVersion: snapshot.snapshotVersion + 1
      })
      this.deps.scheduleMobileSnapshot(worktreeId)
      return
    }
  }
}
