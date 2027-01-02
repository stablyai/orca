import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { SessionPtyOwnership } from '../../session-lifecycle/projection/session-pty-ownership'
import type { ExpiredSshPaneLeases } from '../../session-lifecycle/projection/expired-ssh-pane-leases'
import type { HeadlessBrowserTabRows } from '../../session-lifecycle/projection/headless-browser-tab-rows'
import type { HeadlessBrowserTabReconciliation } from '../../session-lifecycle/projection/reconcile-headless-mobile-session-browser-tabs'
import { liveRepoIdsWithRowlessWslMoved } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import {
  normalizeMobileSessionTabSelection,
  restoreLegacyMobileSessionNavigation
} from '../layout/mobile-session-tab-selection'
import { basePublicationEpoch } from './mobile-session-publication-epoch'
import { hasServeOrSshOwnedBinding } from '../../session-lifecycle/projection/runtime-owned-pty-id'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { withRuntimeBrowserEngineSessionTabsPass } from '../../browser/installation/runtime-browser-commands-factory'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { buildHeadlessMobileSessionTerminalTabs } from '../../terminal/surface/mobile-session-terminal-projection'
import { buildHeadlessMobileSessionEditorTabs } from './headless-editor-tabs'
import type { RuntimeMobileSessionSnapshotTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  collectHeadlessParentTabOrder,
  getHeadlessMobileSessionGroupId,
  pickHeadlessActiveTerminalTab,
  pickRestoredActiveGroupId
} from '../../terminal/surface/mobile-session-layout-projection'
import {
  keepSnapshotChatTabs,
  mergeMobileSessionSnapshotTabs
} from '../../session-lifecycle/projection/mobile-session-tab-merge'
import { buildHydratedMobileSessionTabGroups } from './headless-hydration-tab-groups'
import {
  headlessMobileSnapshotContentUnchanged,
  isHeadlessBuiltPublication
} from '../publication/mobile-session-snapshot-equality'
import { windowOwns } from '../person/person-workspace-target'

export type HeadlessTabHydrationOptions = {
  force?: boolean
  allowAttachedWindow?: boolean
  onlyRuntimeOwnedTerminals?: boolean
  runtimeOwnedTerminalCandidateKnown?: boolean
  workspaceSession?: WorkspaceSessionState
}

type PersistedTabs = WorkspaceSessionState['tabsByWorktree'][string]

type HeadlessTabHydrationHost = {
  getStore(): RuntimeStore | null
  getSession(worktreeId: string): WorkspaceSessionState | null
  hasAuthoritativeWindow(): boolean
  /** Whether any browser of this host runs pages, of the workspace when one is named. */
  runsBrowserPages(worktreeId: string | undefined): boolean
  mainWritesRows(worktreeId: string): boolean
  refreshMainWrittenPages(worktreeId: string): boolean
  getRows(worktreeId: string): RuntimeMobileSessionTabsSnapshot | undefined
  storeRows(worktreeId: string, rows: RuntimeMobileSessionTabsSnapshot): void
}

/** Rebuilds session tab rows from the saved workspace session, for the workspaces no window lists. */
export class HeadlessTabHydration {
  constructor(
    private readonly host: HeadlessTabHydrationHost,
    private readonly rows: {
      ptyOwnership: SessionPtyOwnership
      expiredSshPanes: ExpiredSshPaneLeases
      browserTabRows: HeadlessBrowserTabRows
      browserTabs: HeadlessBrowserTabReconciliation
    }
  ) {}

  /** Returns the workspaces it reconciled in place, so callers avoid repeating them. */
  hydrate(worktreeId?: string, options: HeadlessTabHydrationOptions = {}): Set<string> {
    return withRuntimeBrowserEngineSessionTabsPass(() => {
      const reconciledWorktreeIds = new Set<string>()
      // A teammate's own workspace is headless beside the owner's window, as on a paired server.
      const hasAuthoritativeWindow =
        (worktreeId === undefined || windowOwns(worktreeId)) && this.host.hasAuthoritativeWindow()
      if (hasAuthoritativeWindow && options.allowAttachedWindow !== true) {
        return reconciledWorktreeIds
      }
      const session = this.readSession(worktreeId, options)
      if (!session || this.hasNoRuntimeRows(session, worktreeId, options)) {
        return reconciledWorktreeIds
      }
      const isOfRemovedRepo = this.removedRepoCheck()
      for (const [entryWorktreeId, persistedTabs] of persistedTabEntries(session, worktreeId)) {
        // Main writes these rows (main-surfaces-part.ts); only the runtime's browser pages refresh.
        if (this.host.mainWritesRows(entryWorktreeId)) {
          if (this.host.refreshMainWrittenPages(entryWorktreeId)) {
            reconciledWorktreeIds.add(entryWorktreeId)
          }
          continue
        }
        if (isOfRemovedRepo(entryWorktreeId)) {
          continue
        }
        if (this.reconcileBrowserRows(entryWorktreeId, options)) {
          reconciledWorktreeIds.add(entryWorktreeId)
          // Rebuild immediately after the last browser closes instead of serving one empty browser-only snapshot.
          if (this.readRebuildable(entryWorktreeId)) {
            continue
          }
        }
        this.rebuild(entryWorktreeId, persistedTabs, session, {
          onlyRuntimeOwnedTerminals: options.onlyRuntimeOwnedTerminals === true,
          hasAuthoritativeWindow
        })
      }
      return reconciledWorktreeIds
    })
  }

  private readSession(
    worktreeId: string | undefined,
    options: HeadlessTabHydrationOptions
  ): WorkspaceSessionState | null | undefined {
    return (
      options.workspaceSession ??
      (worktreeId ? this.host.getSession(worktreeId) : this.host.getStore()?.getWorkspaceSession())
    )
  }

  /** Runtime-only hydration without owned terminals or browsers yields no rows; graph sync skips the rebuilds. */
  private hasNoRuntimeRows(
    session: WorkspaceSessionState,
    worktreeId: string | undefined,
    options: HeadlessTabHydrationOptions
  ): boolean {
    if (
      options.onlyRuntimeOwnedTerminals !== true ||
      this.host.runsBrowserPages(worktreeId) ||
      options.runtimeOwnedTerminalCandidateKnown === true
    ) {
      return false
    }
    const { ptyOwnership } = this.rows
    return worktreeId
      ? !ptyOwnership.worktreeHasCandidate(
          session,
          worktreeId,
          session.tabsByWorktree[worktreeId] ?? []
        )
      : !ptyOwnership.sessionHasCandidate(session)
  }

  /**
   * Saved keys of removed repos would show phantom workspaces.
   * Repos are listed only once a workspace names one; an unreadable list counts as "not removed".
   */
  private removedRepoCheck(): (worktreeId: string) => boolean {
    let liveRepoIds: Set<string> | null | undefined
    return (worktreeId) => {
      const repoId = splitWorktreeIdForFilesystem(worktreeId)?.repoId
      if (!repoId) {
        return false
      }
      if (liveRepoIds === undefined) {
        liveRepoIds = liveRepoIdsWithRowlessWslMoved(this.host.getStore())
      }
      return liveRepoIds !== null && !liveRepoIds.has(repoId)
    }
  }

  /** Terminal rows are stable, so a listed workspace only needs its live browser rows. False when it needs a rebuild. */
  private reconcileBrowserRows(worktreeId: string, options: HeadlessTabHydrationOptions): boolean {
    const stored = this.readRebuildable(worktreeId)
    if (
      !stored ||
      stored.tabs.length === 0 ||
      options.force === true ||
      options.onlyRuntimeOwnedTerminals === true
    ) {
      return false
    }
    this.rows.browserTabs.reconcile(worktreeId, stored)
    return true
  }

  private rebuild(
    worktreeId: string,
    persistedTabs: PersistedTabs,
    session: WorkspaceSessionState,
    scope: { onlyRuntimeOwnedTerminals: boolean; hasAuthoritativeWindow: boolean }
  ): void {
    const existing = this.readRebuildable(worktreeId)
    const currentNavigation = this.host.getRows(worktreeId)
    // Windowless hosts have no other row publisher; a filtered seed would suppress the full rebuild.
    const runtimeOwnedOnly =
      scope.onlyRuntimeOwnedTerminals && (existing !== undefined || scope.hasAuthoritativeWindow)
    const terminalTabs = buildHeadlessMobileSessionTerminalTabs(
      worktreeId,
      persistedTabs,
      session,
      this.host.getStore()?.getSettings?.()?.tabAutoGenerateTitle === true,
      this.host.getStore()?.getWorkspaceSession()
    ).filter(
      (tab) =>
        !runtimeOwnedOnly ||
        hasServeOrSshOwnedBinding(tab) ||
        this.rows.expiredSshPanes.hasPane(worktreeId, tab)
    )
    // Always include offscreen browsers; the runtime-only filter limits PTY ownership, not browser rows.
    const browserTabs = this.rows.browserTabRows.build(worktreeId)
    // Runtime-only merges inherit renderer editors instead of publishing their own.
    const editorTabs = runtimeOwnedOnly
      ? []
      : buildHeadlessMobileSessionEditorTabs(worktreeId, session)
    if (
      terminalTabs.length + editorTabs.length + browserTabs.length === 0 &&
      currentNavigation?.tabGroups === undefined &&
      !session.tabGroups?.[worktreeId]?.length
    ) {
      return
    }
    const nextSnapshot = buildHydratedSnapshot({
      worktreeId,
      session,
      existing,
      currentNavigation,
      mergesIntoExisting: scope.onlyRuntimeOwnedTerminals,
      terminalTabs,
      editorTabs,
      browserTabs
    })
    // Retain the existing object and version for equal projections so unchanged graph syncs do not fan out.
    if (
      !currentNavigation ||
      !headlessMobileSnapshotContentUnchanged(currentNavigation, nextSnapshot)
    ) {
      this.host.storeRows(worktreeId, nextSnapshot)
    }
  }

  /** A stored snapshot, or undefined when it is one this host built and left empty. */
  private readRebuildable(worktreeId: string): RuntimeMobileSessionTabsSnapshot | undefined {
    const stored = this.host.getRows(worktreeId)
    // Empty headless-built snapshots cannot seed refreshes or browser-only rebuilds hide every terminal.
    return stored && stored.tabs.length === 0 && isHeadlessBuiltPublication(stored.publicationEpoch)
      ? undefined
      : stored
  }
}

function persistedTabEntries(
  session: WorkspaceSessionState,
  worktreeId: string | undefined
): (readonly [string, PersistedTabs])[] {
  if (worktreeId !== undefined) {
    return [[worktreeId, session.tabsByWorktree[worktreeId] ?? []]]
  }
  // A worktree whose only tabs are editors has no tabsByWorktree key.
  const worktreeIds = new Set([
    ...Object.keys(session.tabsByWorktree ?? {}),
    ...Object.keys(session.openFilesByWorktree ?? {}),
    ...Object.keys(session.tabGroups ?? {})
  ])
  return [...worktreeIds].map((id) => [id, session.tabsByWorktree?.[id] ?? []] as const)
}

function buildHydratedSnapshot({
  worktreeId,
  session,
  existing,
  currentNavigation,
  mergesIntoExisting,
  terminalTabs,
  editorTabs,
  browserTabs
}: {
  worktreeId: string
  session: WorkspaceSessionState
  existing: RuntimeMobileSessionTabsSnapshot | undefined
  /** The stored rows even when they are empty and cannot seed a rebuild. */
  currentNavigation: RuntimeMobileSessionTabsSnapshot | undefined
  /** Adds the runtime's own rows to `existing`, when there is one, instead of replacing it. */
  mergesIntoExisting: boolean
  terminalTabs: ReturnType<typeof buildHeadlessMobileSessionTerminalTabs>
  editorTabs: ReturnType<typeof buildHeadlessMobileSessionEditorTabs>
  browserTabs: ReturnType<HeadlessBrowserTabRows['build']>
}): RuntimeMobileSessionTabsSnapshot {
  const tabs: RuntimeMobileSessionSnapshotTab[] = [...terminalTabs, ...editorTabs, ...browserTabs]
  const activeTab = pickHeadlessActiveTerminalTab(terminalTabs)
  const mergedTabs =
    mergesIntoExisting && existing
      ? mergeMobileSessionSnapshotTabs(existing.tabs, tabs)
      : keepSnapshotChatTabs(tabs, existing)
  const mergedActiveTab =
    existing?.tabs.find((tab) => tab.id === existing.activeTabId) ??
    activeTab ??
    editorTabs.find((tab) => tab.isActive) ??
    mergedTabs[0] ??
    null
  const {
    nextTabGroups,
    hasCurrentNavigation,
    navigationLayout,
    navigationActiveGroupId,
    activeTopLevelId
  } = buildHydratedMobileSessionTabGroups({
    worktreeId,
    session,
    currentNavigation,
    existing,
    mergedTabs,
    mergedActiveTab,
    groupId: getHeadlessMobileSessionGroupId(worktreeId),
    tabOrder: [
      ...collectHeadlessParentTabOrder(terminalTabs),
      ...editorTabs.map((tab) => tab.id),
      ...browserTabs.map((tab) => tab.id)
    ]
  })
  // Keep renderer base epochs when merging runtime rows, or preservation misclassifies renderer tabs as runtime-owned and resurrects closed tabs.
  const isRendererMerge =
    mergesIntoExisting &&
    existing !== undefined &&
    !isHeadlessBuiltPublication(existing.publicationEpoch)
  const rebuiltSnapshot: RuntimeMobileSessionTabsSnapshot = {
    ...(isRendererMerge ? { browserPageInventory: existing.browserPageInventory } : {}),
    worktree: existing?.worktree ?? worktreeId,
    publicationEpoch: isRendererMerge
      ? basePublicationEpoch(existing.publicationEpoch)
      : `headless-hydrated:${Date.now().toString(36)}`,
    snapshotVersion: (existing?.snapshotVersion ?? 0) + 1,
    activeGroupId:
      hasCurrentNavigation && currentNavigation
        ? currentNavigation.activeGroupId
        : pickRestoredActiveGroupId(nextTabGroups, [navigationActiveGroupId], activeTopLevelId),
    activeTabId: existing?.activeTabId ?? mergedActiveTab?.id ?? null,
    activeTabType: mergedActiveTab?.type ?? null,
    tabGroups: nextTabGroups,
    // Group navigation and topology must come from the same publication.
    ...(navigationLayout !== undefined ? { tabGroupLayout: navigationLayout } : {}),
    tabs: mergedTabs
  }
  return currentNavigation && !hasCurrentNavigation
    ? restoreLegacyMobileSessionNavigation(rebuiltSnapshot, currentNavigation)
    : normalizeMobileSessionTabSelection(rebuiltSnapshot)
}
