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

export type HeadlessTabHydrationHost = {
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

  hydrate(worktreeId?: string, options: HeadlessTabHydrationOptions = {}): Set<string> {
    return withRuntimeBrowserEngineSessionTabsPass(() => {
      // Report in-place reconciliations so callers avoid repeating them.
      const reconciledWorktreeIds = new Set<string>()
      // A teammate's own workspace is headless beside the owner's window, as on a paired server.
      const hasAuthoritativeWindow =
        (worktreeId === undefined || windowOwns(worktreeId)) && this.host.hasAuthoritativeWindow()
      if (hasAuthoritativeWindow && options.allowAttachedWindow !== true) {
        return reconciledWorktreeIds
      }
      const session =
        options.workspaceSession ??
        (worktreeId
          ? this.host.getSession(worktreeId)
          : this.host.getStore()?.getWorkspaceSession?.())
      if (!session) {
        return reconciledWorktreeIds
      }
      // Runtime-only hydration without owned terminals/offscreen backend always yields zero rows; skip per-workspace rebuilds on graph sync.
      if (
        options.onlyRuntimeOwnedTerminals === true &&
        !this.host.runsBrowserPages(worktreeId) &&
        options.runtimeOwnedTerminalCandidateKnown !== true &&
        !(worktreeId
          ? this.rows.ptyOwnership.worktreeHasCandidate(
              session,
              worktreeId,
              session.tabsByWorktree[worktreeId] ?? []
            )
          : this.rows.ptyOwnership.sessionHasCandidate(session))
      ) {
        return reconciledWorktreeIds
      }
      // A worktree whose only tabs are editors has no tabsByWorktree key.
      const entries =
        worktreeId !== undefined
          ? ([[worktreeId, session.tabsByWorktree[worktreeId] ?? []]] as const)
          : [
              ...new Set([
                ...Object.keys(session.tabsByWorktree ?? {}),
                ...Object.keys(session.openFilesByWorktree ?? {}),
                ...Object.keys(session.tabGroups ?? {})
              ])
            ].map((id) => [id, session.tabsByWorktree?.[id] ?? []] as const)
      // Skip removed-repo session keys to avoid phantom workspaces; resolve inventory lazily for parseable keys and preserve unknown inventory as unavailable.
      let liveRepoIds: Set<string> | null | undefined
      for (const [entryWorktreeId, persistedTabs] of entries) {
        // Main writes these rows (main-terminal-surfaces.ts); only the runtime's browser pages refresh.
        if (this.host.mainWritesRows(entryWorktreeId)) {
          if (this.host.refreshMainWrittenPages(entryWorktreeId)) {
            reconciledWorktreeIds.add(entryWorktreeId)
          }
          continue
        }
        const ownerRepoId = splitWorktreeIdForFilesystem(entryWorktreeId)?.repoId
        if (ownerRepoId) {
          if (liveRepoIds === undefined) {
            liveRepoIds = liveRepoIdsWithRowlessWslMoved(this.host.getStore())
          }
          if (liveRepoIds && !liveRepoIds.has(ownerRepoId)) {
            continue
          }
        }
        const stored = this.readRebuildable(entryWorktreeId)
        if (
          stored &&
          stored.tabs.length > 0 &&
          options.force !== true &&
          options.onlyRuntimeOwnedTerminals !== true
        ) {
          // Terminal rows are stable; refresh only live browser rows to capture creates/closes without rebuilding terminals.
          this.rows.browserTabs.reconcile(entryWorktreeId, stored)
          reconciledWorktreeIds.add(entryWorktreeId)
          // Rebuild immediately after the last browser closes instead of serving one empty browser-only snapshot.
          if (this.readRebuildable(entryWorktreeId)) {
            continue
          }
        }
        const existing = this.readRebuildable(entryWorktreeId)
        const currentNavigation = this.host.getRows(entryWorktreeId)
        // Windowless hosts have no other row publisher; a filtered seed would suppress the full rebuild.
        const runtimeOwnedOnly =
          options.onlyRuntimeOwnedTerminals === true &&
          (existing !== undefined || hasAuthoritativeWindow)
        const terminalTabs = buildHeadlessMobileSessionTerminalTabs(
          entryWorktreeId,
          persistedTabs,
          session,
          this.host.getStore()?.getSettings?.()?.tabAutoGenerateTitle === true,
          this.host.getStore()?.getWorkspaceSession?.()
        ).filter(
          (tab) =>
            !runtimeOwnedOnly ||
            hasServeOrSshOwnedBinding(tab) ||
            this.rows.expiredSshPanes.hasPane(entryWorktreeId, tab)
        )
        // Always include offscreen browsers; the runtime-only filter limits PTY ownership, not browser rows.
        const browserTabs = this.rows.browserTabRows.build(entryWorktreeId)
        // Runtime-only merges inherit renderer editors instead of publishing their own.
        const editorTabs = runtimeOwnedOnly
          ? []
          : buildHeadlessMobileSessionEditorTabs(entryWorktreeId, session)
        const tabs: RuntimeMobileSessionSnapshotTab[] = [
          ...terminalTabs,
          ...editorTabs,
          ...browserTabs
        ]
        if (
          tabs.length === 0 &&
          currentNavigation?.tabGroups === undefined &&
          !session.tabGroups?.[entryWorktreeId]?.length
        ) {
          continue
        }
        const activeTab = pickHeadlessActiveTerminalTab(terminalTabs)
        const tabOrder = [
          ...collectHeadlessParentTabOrder(terminalTabs),
          ...editorTabs.map((tab) => tab.id),
          ...browserTabs.map((tab) => tab.id)
        ]
        const groupId = getHeadlessMobileSessionGroupId(entryWorktreeId)
        const mergedTabs =
          options.onlyRuntimeOwnedTerminals === true && existing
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
          worktreeId: entryWorktreeId,
          session,
          currentNavigation,
          existing,
          mergedTabs,
          mergedActiveTab,
          groupId,
          tabOrder
        })
        // Keep renderer base epochs when merging runtime rows, or preservation misclassifies renderer tabs as runtime-owned and resurrects closed tabs.
        const isRendererMerge =
          options.onlyRuntimeOwnedTerminals === true &&
          existing !== undefined &&
          !isHeadlessBuiltPublication(existing.publicationEpoch)
        const rebuiltSnapshot: RuntimeMobileSessionTabsSnapshot = {
          ...(isRendererMerge ? { browserPageInventory: existing.browserPageInventory } : {}),
          worktree: existing?.worktree ?? entryWorktreeId,
          publicationEpoch: isRendererMerge
            ? basePublicationEpoch(existing.publicationEpoch)
            : `headless-hydrated:${Date.now().toString(36)}`,
          snapshotVersion: (existing?.snapshotVersion ?? 0) + 1,
          activeGroupId:
            hasCurrentNavigation && currentNavigation
              ? currentNavigation.activeGroupId
              : pickRestoredActiveGroupId(
                  nextTabGroups,
                  [navigationActiveGroupId],
                  activeTopLevelId
                ),
          activeTabId: existing?.activeTabId ?? mergedActiveTab?.id ?? null,
          activeTabType: mergedActiveTab?.type ?? null,
          tabGroups: nextTabGroups,
          // Group navigation and topology must come from the same publication.
          ...(navigationLayout !== undefined ? { tabGroupLayout: navigationLayout } : {}),
          tabs: mergedTabs
        }
        const nextSnapshot =
          currentNavigation && !hasCurrentNavigation
            ? restoreLegacyMobileSessionNavigation(rebuiltSnapshot, currentNavigation)
            : normalizeMobileSessionTabSelection(rebuiltSnapshot)
        // Retain the existing object and version for equal projections so unchanged graph syncs do not fan out.
        if (
          !currentNavigation ||
          !headlessMobileSnapshotContentUnchanged(currentNavigation, nextSnapshot)
        ) {
          this.host.storeRows(entryWorktreeId, nextSnapshot)
        }
      }
      return reconciledWorktreeIds
    })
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
