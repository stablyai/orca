import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsSnapshot
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { ClientSessionTabSelectionStore } from '../../client/navigation/client-session-tab-selection'
import type {
  AcceptedRendererMobileSnapshot,
  RemovedMobileSessionWorktree
} from '../../construction/runtime-session-state-types'
import type { MobileSessionTabsAgentStatusHeartbeat } from '../../session-lifecycle/publication/mobile-session-tabs-agent-status-heartbeat'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import { withAcceptedBrowserPageInventory } from '../inventory/mobile-session-inventory-base'
import { windowOwns } from '../person/person-workspace-target'
import type { HeldTabLists } from '../publication/held-tab-lists'
import type {
  SessionTabLists,
  SessionTabListsDeps
} from '../publication/session-tab-lists-contract'
import type { SessionTabsPublication } from '../publication/session-tabs-publication'
import { settleAndFenceTabList } from './fenced-tab-list'
import type { HeadlessTabHydration } from './headless-tab-hydration'
import type { HeadlessMobileTabPreservation } from './mobile-session-preservation'
import { absorbHeadlessStructuredAliasSnapshots } from './mobile-session-structured-alias-merge'
import {
  filterAcceptedMobileSessionSnapshots,
  isPreservedMobileSnapshotNoOp,
  MobileSessionSyncTracker,
  reconcileUnchangedMobileWorktrees,
  shouldSkipAcceptedRendererFrame
} from './mobile-session-sync-tracker'
import {
  reconcileUnretainedMobileWorktrees,
  type NonMainSnapshotKeyCache
} from './non-main-snapshot-keys'
import type { PairedRendererTerminals } from './paired-renderer-terminals'
import type { RendererRetiredTerminalTabs } from './renderer-retired-terminal-tabs'
import { WindowTabListAcceptance, type TabListPublisher } from './window-tab-list-acceptance'

/** The tab lists one window sent, and what its sender wants to hear of them. */
type WindowTabListReport = TabListPublisher & {
  readonly snapshots: RuntimeMobileSessionTabsPublication[]
  readonly unchangedWorktreeIds: string[]
  /** Filled with the lists the window must send again in full. */
  readonly resyncWorktreeIds: Set<string>
  /** Filled with the older ids whose lists were folded into one the window sent. */
  readonly absorbedAliases: Map<string, string[]> | undefined
}

export type InstallableTabLists = {
  readonly lists: HeldTabLists
  readonly acceptedWindowSnapshots: Map<string, AcceptedRendererMobileSnapshot>
  readonly removedFences: Map<string, RemovedMobileSessionWorktree>
  readonly nonMainKeys: NonMainSnapshotKeyCache
  readonly pairedTerminals: PairedRendererTerminals
  readonly retiredTerminals: RendererRetiredTerminalTabs
  readonly preservation: HeadlessMobileTabPreservation
  readonly selections: ClientSessionTabSelectionStore
  readonly statusHeartbeat: MobileSessionTabsAgentStatusHeartbeat
  readonly publication: SessionTabsPublication
  hydrate: HeadlessTabHydration['hydrate']
  announceRemoved(worktreeId: string): void
}

/** Returns the workspaces whose held list is another object than before, so the caller tells their clients alone. */
export function installWindowTabLists(
  deps: SessionTabListsDeps,
  tabs: InstallableTabLists,
  ...[
    snapshots,
    unchangedWorktreeIds = [],
    resyncWorktreeIds = new Set(),
    rendererGeneration,
    publishedSnapshots,
    onTitleAuthorityMutated,
    absorbedAliases,
    publisherWindowId = deps.window.authoritativeWindowId
  ]: Parameters<SessionTabLists['syncMobileSessionTabs']>
): Set<string> {
  if (snapshots === undefined) {
    return new Set()
  }
  return new WindowTabListInstall(deps, tabs, {
    snapshots,
    unchangedWorktreeIds,
    resyncWorktreeIds,
    rendererGeneration,
    publishedSnapshots,
    onTitleAuthorityMutated,
    absorbedAliases,
    publisherWindowId
  }).run()
}

/** Puts one window's tab lists over the ones main holds, keeping what only main knows of. */
class WindowTabListInstall {
  private readonly tracker: MobileSessionSyncTracker
  private readonly acceptance: WindowTabListAcceptance
  private readonly accepted: RuntimeMobileSessionTabsPublication[]
  private readonly blockedWorktreeIds: ReadonlySet<string>
  private readonly incomingWorktreeIds: ReadonlySet<string> | null
  private readonly unchangedWorktreeIds: ReadonlySet<string> | null

  constructor(
    private readonly deps: Pick<
      SessionTabListsDeps,
      'window' | 'host' | 'records' | 'sessions' | 'browser' | 'startupPrompts'
    >,
    private readonly tabs: InstallableTabLists,
    private readonly report: WindowTabListReport
  ) {
    const { acceptedSnapshots, blockedRecreatedWorktreeIds } = filterAcceptedMobileSessionSnapshots(
      {
        snapshots: report.snapshots,
        removedFences: tabs.removedFences,
        getWorktreeMeta: (worktreeId) => deps.host.store?.getWorktreeMeta(worktreeId),
        rendererGeneration: report.rendererGeneration
      }
    )
    this.accepted = acceptedSnapshots
    this.blockedWorktreeIds = blockedRecreatedWorktreeIds
    this.incomingWorktreeIds = nonEmptySet(acceptedSnapshots.map(({ worktree }) => worktree))
    this.unchangedWorktreeIds = nonEmptySet(report.unchangedWorktreeIds)
    this.acceptance = new WindowTabListAcceptance(deps.window, tabs.acceptedWindowSnapshots, report)
    this.tracker = new MobileSessionSyncTracker(tabs.lists.byWorkspace)
  }

  run(): Set<string> {
    this.restorePairedTerminals()
    this.hydrateSavedLists()
    for (const worktreeId of this.blockedWorktreeIds) {
      this.tracker.markNext(worktreeId, this.tabs.lists.byWorkspace.has(worktreeId))
    }
    const mainOwned = startedMainTerminalSurfaces(this.deps.host.service)?.ownedWorkspaces() ?? null
    this.keepUnchangedLists(mainOwned)
    this.installFrames()
    this.settleUnlistedWorkspaces(mainOwned)
    return this.tracker.collectChangedWorktrees()
  }

  private restorePairedTerminals(): void {
    const { pairedTerminals } = this.tabs
    if (pairedTerminals.ptyIds.size === 0) {
      return
    }
    for (const ptyId of pairedTerminals.ptyIds) {
      const pty = this.deps.records.ptysById.get(ptyId)
      if (pty) {
        this.tracker.recordBefore(pty.worktreeId)
      }
    }
    pairedTerminals.restoreLive(null, { missingSnapshotOnly: true, notify: false })
  }

  // Empty renderer frames after HUB restart must retain SSH panes saved in this host partition.
  private hydrateSavedLists(): void {
    for (const [worktreeId, workspaceSession] of this.savedSessionsToHydrate()) {
      this.tracker.recordBefore(worktreeId)
      this.tabs.hydrate(worktreeId, {
        allowAttachedWindow: true,
        onlyRuntimeOwnedTerminals: true,
        ...(workspaceSession ? { runtimeOwnedTerminalCandidateKnown: true, workspaceSession } : {})
      })
    }
  }

  /** Scans each persisted host partition once per graph sync, not once per workspace. */
  private savedSessionsToHydrate(): ReadonlyMap<string, WorkspaceSessionState | null> {
    const runsOffscreenPages = Boolean(this.deps.browser.offscreenBrowserBackend)
    const targets = new Map<string, WorkspaceSessionState | null>(
      this.deps.sessions.getWorkspaceSessionHydrationTargets(runsOffscreenPages)
    )
    if (runsOffscreenPages) {
      for (const { worktree } of this.accepted) {
        if (!targets.has(worktree)) {
          targets.set(worktree, null)
        }
      }
    }
    return targets
  }

  // Renderers omit unchanged snapshots; keep them live unless accepted state is missing or preserved runtime rows went stale, then request republish.
  private keepUnchangedLists(mainOwned: ReadonlySet<string> | null): void {
    reconcileUnchangedMobileWorktrees({
      unchangedWorktreeIds: this.report.unchangedWorktreeIds,
      mainWrites: (worktreeId) => mainOwned?.has(worktreeId) ?? false,
      snapshots: this.tabs.lists.byWorkspace,
      acceptedByWorktree: this.tabs.acceptedWindowSnapshots,
      removedFences: this.tabs.removedFences,
      incomingWorktreeIds: this.incomingWorktreeIds,
      tracker: this.tracker,
      resyncWorktreeIds: this.report.resyncWorktreeIds,
      isOwnedByOtherLiveWindow: (worktreeId) =>
        this.acceptance.isOwnedByOtherLiveWindow(worktreeId),
      hasStalePreservedTab: (stored, keys) => this.tabs.preservation.hasStaleTab(stored, keys),
      deleteAccepted: (worktreeId) => this.acceptance.forget(worktreeId)
    })
  }

  private installFrames(): void {
    for (const frame of this.accepted) {
      const existing = this.tabs.lists.byWorkspace.get(frame.worktree)
      this.tracker.markNext(frame.worktree, existing !== undefined)
      const snapshot = this.snapshotToInstall(frame, existing)
      if (!snapshot) {
        continue
      }
      const fenced = settleAndFenceTabList(this.deps, snapshot)
      this.tabs.retiredTerminals.releaseOwnership(fenced, existing)
      this.storeSnapshot(fenced, existing)
      this.acceptance.accept(snapshot, fenced)
    }
  }

  /** The frame with its page inventory, or null when main already has it or lacks the inventory it names. */
  private snapshotToInstall(
    frame: RuntimeMobileSessionTabsPublication,
    existing: RuntimeMobileSessionTabsSnapshot | undefined
  ): RuntimeMobileSessionTabsSnapshot | null {
    // Order renderer frames by their own accepted pair; main-local version bumps must not reject newer renderer revisions.
    const accepted = this.tabs.acceptedWindowSnapshots.get(frame.worktree)
    const superseded = shouldSkipAcceptedRendererFrame(frame, existing, accepted, (stored, keys) =>
      this.tabs.preservation.hasStaleTab(stored, keys)
    )
    if (superseded) {
      return null
    }
    const snapshot = withAcceptedBrowserPageInventory(frame, accepted)
    if (!snapshot) {
      // Keep the stored snapshot (and its inventory) until the full resend; the dropped pair lets that resend through.
      this.report.resyncWorktreeIds.add(frame.worktree)
      this.acceptance.forget(frame.worktree)
    }
    return snapshot
  }

  private storeSnapshot(
    fenced: RuntimeMobileSessionTabsSnapshot,
    existing: RuntimeMobileSessionTabsSnapshot | undefined
  ): void {
    const { worktree } = fenced
    const absorbed = this.absorbAliases(worktree, existing)
    const next = this.tabs.preservation.merge(fenced, absorbed.existing)
    // Keep stored versions strictly increasing past main-local bumps or clients discard accepted renderer content as stale.
    const snapshotVersion = existing
      ? Math.max(next.snapshotVersion, existing.snapshotVersion + 1)
      : next.snapshotVersion
    this.tracker.recordBefore(worktree)
    this.tabs.lists.store(
      worktree,
      snapshotVersion === next.snapshotVersion ? next : { ...next, snapshotVersion }
    )
    if (absorbed.absorbedWorktreeIds.length > 0) {
      this.report.absorbedAliases?.set(worktree, absorbed.absorbedWorktreeIds)
    }
    if (!existing) {
      this.tracker.noteInserted()
    }
  }

  /** Folds lists held under another id of the same workspace into the one the window sent. */
  private absorbAliases(worktree: string, existing: RuntimeMobileSessionTabsSnapshot | undefined) {
    const { lists, acceptedWindowSnapshots, selections } = this.tabs
    const absorbed = absorbHeadlessStructuredAliasSnapshots({
      snapshots: lists.byWorkspace,
      frameWorktree: worktree,
      existing,
      incomingWorktreeIds: this.incomingWorktreeIds,
      unchangedWorktreeIds: this.unchangedWorktreeIds,
      hasAcceptedRendererSnapshot: (id) => acceptedWindowSnapshots.has(id),
      tryGetHostId: (id) => this.deps.sessions.workspaceSessions.tryGetHostId(id)
    })
    for (const aliasId of absorbed.absorbedWorktreeIds) {
      selections.migrateWorktree(aliasId, worktree)
      this.dropList(aliasId)
    }
    return absorbed
  }

  /** A list this window no longer names keeps the tabs the runtime itself runs, and otherwise goes. */
  private settleUnlistedWorkspaces(mainOwned: ReadonlySet<string> | null): void {
    const { lists, preservation } = this.tabs
    reconcileUnretainedMobileWorktrees({
      unretainedEntries: this.unlistedWorkspaces(mainOwned),
      nextWorktrees: this.tracker.nextWorktrees,
      // The window's graph names only its own workspaces; neither another live window's nor a teammate's is its to drop.
      isOwnedByOtherLiveWindow: (worktreeId) =>
        this.acceptance.isOwnedByOtherLiveWindow(worktreeId) || !windowOwns(worktreeId),
      buildPreserved: (existing) => preservation.buildSnapshot(existing),
      isPreservedNoOp: isPreservedMobileSnapshotNoOp,
      recordBefore: (worktreeId) => this.tracker.recordBefore(worktreeId),
      storeSnapshot: (worktreeId, snapshot) => lists.store(worktreeId, snapshot),
      deleteAccepted: (worktreeId) => this.acceptance.forget(worktreeId),
      retireWorktree: (worktreeId) => {
        this.dropList(worktreeId)
        this.tabs.announceRemoved(worktreeId)
      }
    })
  }

  /** Null when every list is accounted for, which spares a steady sync a copy of them all. */
  private unlistedWorkspaces(
    mainOwned: ReadonlySet<string> | null
  ): [string, RuntimeMobileSessionTabsSnapshot][] | null {
    const { byWorkspace } = this.tabs.lists
    const { nextWorktrees } = this.tracker
    if (mainOwned) {
      return this.tabs.nonMainKeys.collectUnretained(byWorkspace, mainOwned, nextWorktrees)
    }
    return this.tracker.hasUnretainedWorktrees() ? Array.from(byWorkspace) : null
  }

  private dropList(worktreeId: string): void {
    const { lists, statusHeartbeat, publication } = this.tabs
    this.report.onTitleAuthorityMutated?.(worktreeId)
    lists.byWorkspace.delete(worktreeId)
    statusHeartbeat.removeWorktree(worktreeId)
    this.acceptance.forget(worktreeId)
    publication.cancelScheduled(worktreeId)
  }
}

function nonEmptySet(ids: readonly string[]): ReadonlySet<string> | null {
  return ids.length > 0 ? new Set(ids) : null
}
