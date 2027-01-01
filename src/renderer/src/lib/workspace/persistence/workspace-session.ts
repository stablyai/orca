import type { WorkspaceVisibleTabType } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import { isMarkdownPreviewFileId } from '../../../../../shared/workspace-layout/editor-tabs/markdown-preview-file-id'
import { ownedEditorSshExecutionHostId } from '#shared/workspace-session/workspace-session-pane-ownership'
import { pruneLocalTerminalScrollbackBuffers } from '../../../../../shared/workspace-session/workspace-session-terminal-buffers'
import { normalizeBrowserHistoryEntries } from '../../../../../shared/workspace-session/workspace-session-browser-history'
import { normalizeWorkspaceDocHistoryEntries } from '../../../../../shared/workspace-session/workspace-doc-history'
import type { AppState } from '../../../store/types'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { getIndexedRepoMap } from '../../../store/repos/repository-catalog-index'
import { getIndexedLastWorktreeRepoId, hasAnySshRepo } from './workspace-session-terminal-indexes'
import { getRepoSshConnectionId } from '../../../../../shared/execution-host/execution-host'
import type { OpenFile } from '../../../store/slices/editor/types/open-file'
import { buildPersistedUnifiedTabSessionData } from './workspace-session-unified-tabs'
import { buildLastVisitedAtByWorktreeId } from './workspace-session-focus-recency'
import { buildSleepingAgentSessionData } from './workspace-session-sleeping-agents'
import { buildActiveConnectionIdsAtShutdown } from './workspace-session-reconnect-targets'
import { withoutUnsavedBrowserTabs } from './workspace-session-staged-browser-tabs'
import { savedWorkspaceKey } from './workspace-session-view-routing'
import { buildBrowserSessionData } from './workspace-session-browser-tabs'
import { pickCloseIntents, type CloseIntentFields } from './workspace-session-close-intents'
import { buildSanitizedTabsByWorktree } from './workspace-session-sanitized-tabs'
import { withShownTabLabels, type SavedTitleOptions } from './workspace-session-live-titles'
import { withStrandedEditorDrafts, type StrandedEditorDrafts } from './stranded-editor-drafts'
import { filterPersistedActiveTabTypes } from './workspace-session-editor-filters'
import { isEditDroppedOnClose } from '@/store/slices/editor/closing/edits-dropped-on-close'

/** Why (issue #1158): require both flags so a hydration failure can't overwrite orca-data.json with empty error-path state. */
export function shouldPersistWorkspaceSession(
  state: Pick<AppState, 'workspaceSessionReady' | 'hydrationSucceeded'>
): boolean {
  return state.workspaceSessionReady && state.hydrationSucceeded
}

export type WorkspaceSessionSnapshot = Pick<
  AppState,
  | 'activeRepoId'
  | 'activeWorkspaceKey'
  | 'activeWorktreeId'
  | 'activeTabId'
  | 'tabsByWorktree'
  | 'ptyIdsByTabId'
  | 'terminalLayoutsByTabId'
  | 'localOnlyScrollbackByTabId'
  | 'activeTabIdByWorktree'
  | 'openFiles'
  | 'editorDrafts'
  | 'markdownFrontmatterVisible'
  | 'activeFileIdByWorktree'
  | 'activeTabTypeByWorktree'
  | 'browserTabsByWorktree'
  | 'browserPagesByWorkspace'
  | 'browserAnnotationsByPageId'
  | 'activeBrowserTabIdByWorktree'
  | 'browserUrlHistory'
  | 'workspaceDocHistory'
  | 'remoteBrowserPageHandlesByPageId'
  | 'unifiedTabsByWorktree'
  | 'groupsByWorktree'
  | 'layoutByWorktree'
  | 'activeGroupIdByWorktree'
  | 'sshConnectionStates'
  | 'repos'
  | 'worktreesByRepo'
  | 'lastKnownRelayPtyIdByTabId'
  | 'lastVisitedAtByWorktreeId'
  | 'defaultTerminalTabsAppliedByWorktreeId'
> &
  CloseIntentFields & {
    activeWorkspaceExecutionHostId?: AppState['activeWorkspaceExecutionHostId']
    sleepingAgentSessionsByPaneKey?: AppState['sleepingAgentSessionsByPaneKey']
    /** Optional so the many partial snapshot fixtures keep type-checking; see buildTerminalSessionData. */
    pendingReconnectPtyIdByTabId?: AppState['pendingReconnectPtyIdByTabId']
    deferredSshSessionIdsByTabId?: AppState['deferredSshSessionIdsByTabId']
    strandedEditorDrafts?: AppState['strandedEditorDrafts']
  }

// Why: shallow-equality gate for the debounced session writer; _exhaustive below keeps it in sync with the snapshot type.
export const SESSION_RELEVANT_FIELDS = [
  'activeRepoId',
  'activeWorkspaceKey',
  'activeWorkspaceExecutionHostId',
  'activeWorktreeId',
  'activeTabId',
  'tabsByWorktree',
  'ptyIdsByTabId',
  'terminalLayoutsByTabId',
  'localOnlyScrollbackByTabId',
  'activeTabIdByWorktree',
  'openFiles',
  'editorDrafts',
  'markdownFrontmatterVisible',
  'activeFileIdByWorktree',
  'activeTabTypeByWorktree',
  'browserTabsByWorktree',
  'browserPagesByWorkspace',
  'browserAnnotationsByPageId',
  'activeBrowserTabIdByWorktree',
  'browserUrlHistory',
  'workspaceDocHistory',
  'remoteBrowserPageHandlesByPageId',
  'unifiedTabsByWorktree',
  'groupsByWorktree',
  'layoutByWorktree',
  'activeGroupIdByWorktree',
  'sshConnectionStates',
  'repos',
  'worktreesByRepo',
  'lastKnownRelayPtyIdByTabId',
  'lastVisitedAtByWorktreeId',
  'defaultTerminalTabsAppliedByWorktreeId',
  'sleepingAgentSessionsByPaneKey',
  'clientHostedBrowserCloseIntentsByEnvironment',
  'pairedTerminalTabCloseIntentsByEnvironment',
  'pendingReconnectPtyIdByTabId',
  'deferredSshSessionIdsByTabId',
  'strandedEditorDrafts'
] as const satisfies readonly (keyof WorkspaceSessionSnapshot)[]

export type SessionRelevantField = (typeof SESSION_RELEVANT_FIELDS)[number]

type _MissingSessionField = Exclude<
  keyof WorkspaceSessionSnapshot,
  (typeof SESSION_RELEVANT_FIELDS)[number]
>
void (true satisfies [_MissingSessionField] extends [never] ? true : never)

/** Build the editor-file portion of the workspace session for persistence.
 *  Only edit-mode files are saved — diffs and conflict views are transient. */
export function buildEditorSessionData(
  openFiles: OpenFile[],
  editorDrafts: Record<string, string>,
  markdownFrontmatterVisible: Record<string, boolean>,
  activeFileIdByWorktree: Record<string, string | null>,
  activeTabTypeByWorktree: Record<string, WorkspaceVisibleTabType>,
  strandedEditorDrafts: StrandedEditorDrafts = {}
): Pick<
  WorkspaceSessionState,
  | 'openFilesByWorktree'
  | 'activeFileIdByWorktree'
  | 'activeTabTypeByWorktree'
  | 'markdownFrontmatterVisible'
> {
  const byWorktree: Record<string, PersistedOpenFile[]> = {}
  let persistedActiveFileIdByWorktree: Record<string, string> = {}
  let persistedMarkdownFrontmatterVisible: Record<string, boolean> = {}
  if (openFiles.length > 0) {
    const editFiles = openFiles.filter((f) => f.mode === 'edit')
    const editFileIdsByWorktree: Record<string, Set<string>> = {}
    for (const f of editFiles) {
      const arr = byWorktree[f.worktreeId] ?? (byWorktree[f.worktreeId] = [])
      // Why: never persist a dirty draft for a read-only tab — restoring one would reintroduce writable/hot-exit state for an agent transcript.
      const dirtyDraftContent =
        f.isDirty && f.readOnly !== true && !isEditDroppedOnClose(f.id)
          ? editorDrafts[f.id]
          : undefined
      const executionHostId =
        !f.externalSshTargetId?.trim() && !f.runtimeEnvironmentId?.trim()
          ? ownedEditorSshExecutionHostId(
              f.executionHostId ?? f.operationProvenance?.generation.route.executionHostId
            )
          : undefined
      arr.push({
        filePath: f.filePath,
        relativePath: f.relativePath,
        worktreeId: f.worktreeId,
        language: f.language,
        isPreview: f.isPreview || undefined,
        runtimeEnvironmentId: f.runtimeEnvironmentId,
        ...(f.mirroredFromRuntimeSession === true ? { mirroredFromRuntimeSession: true } : {}),
        externalSshTargetId: f.externalSshTargetId,
        ...(executionHostId ? { executionHostId } : {}),
        isUntitled: f.isUntitled || undefined,
        deleteUntouchedOnClose: f.isUntitled ? f.deleteUntouchedOnClose : undefined,
        // Why: persist readOnly only when true; absence is the writable default on restore.
        ...(f.readOnly === true ? { readOnly: true } : {}),
        ...(f.readOnly === true && f.liveTail === true ? { liveTail: true } : {}),
        ...(dirtyDraftContent !== undefined ? { dirtyDraftContent } : {}),
        // Why: baseline travels with the draft so restore can detect a changed-on-disk conflict before autosave clobbers an offline agent write.
        ...(dirtyDraftContent !== undefined && f.lastKnownDiskSignature
          ? { lastKnownDiskSignature: f.lastKnownDiskSignature }
          : {})
      })
      const ids =
        editFileIdsByWorktree[f.worktreeId] ?? (editFileIdsByWorktree[f.worktreeId] = new Set())
      ids.add(f.id)
    }

    const restorablePrFileIds = new Set(
      openFiles.filter((f) => f.mode === 'pull-request').map((f) => f.id)
    )
    const activeFileEntries: [string, string][] = []
    for (const [worktreeId, fileId] of Object.entries(activeFileIdByWorktree)) {
      if (
        fileId &&
        (editFileIdsByWorktree[worktreeId]?.has(fileId) ||
          restorablePrFileIds.has(fileId) ||
          isMarkdownPreviewFileId(fileId))
      ) {
        activeFileEntries.push([worktreeId, fileId])
      }
    }
    persistedActiveFileIdByWorktree = Object.fromEntries(activeFileEntries)
    const allEditFileIds = new Set(Object.values(editFileIdsByWorktree).flatMap((ids) => [...ids]))
    // Why: preserve the value so per-file hide overrides survive restart (map only carries `false`; visible is the default).
    persistedMarkdownFrontmatterVisible = Object.fromEntries(
      Object.entries(markdownFrontmatterVisible ?? {}).filter(([fileId]) =>
        allEditFileIds.has(fileId)
      )
    )
  }

  const persistedActiveTabTypeByWorktree = filterPersistedActiveTabTypes(
    activeTabTypeByWorktree,
    persistedActiveFileIdByWorktree
  )

  return {
    // Why: the window rebuilds this field wholesale, so drafts it could not restore are written back.
    openFilesByWorktree: withStrandedEditorDrafts(byWorktree, strandedEditorDrafts),
    activeFileIdByWorktree: persistedActiveFileIdByWorktree,
    activeTabTypeByWorktree: persistedActiveTabTypeByWorktree,
    markdownFrontmatterVisible: persistedMarkdownFrontmatterVisible
  }
}

export function buildTerminalSessionData(
  snapshot: WorkspaceSessionSnapshot
): Pick<WorkspaceSessionState, 'activeWorktreeIdsOnShutdown' | 'remoteSessionIdsByTabId'> {
  const tabsByWorktree = snapshot.tabsByWorktree

  // Why: use ptyIdsByTabId (live PTYs), not tab.ptyId, which sleep preserves as a wake hint and would revive slept worktrees as active.
  const ptyIdsByTabId = snapshot.ptyIdsByTabId
  const hasLivePty = (tabId: string): boolean => (ptyIdsByTabId[tabId]?.length ?? 0) > 0

  // Why: relay reconnect keeps lastKnown but clears tab.ptyId; the !tab.ptyId guard excludes slept tabs (which keep ptyId as a wake hint).
  const lastKnown = snapshot.lastKnownRelayPtyIdByTabId
  // During fresh hydration reconnect maps alone retain relay handles after live/tab bindings clear (#17743); omitting them republishes temporary absence over surviving sessions.
  const pendingReconnect = snapshot.pendingReconnectPtyIdByTabId ?? {}
  const deferredSshSessions = snapshot.deferredSshSessionIdsByTabId ?? {}
  const restoredSessionId = (tabId: string): string | undefined =>
    lastKnown[tabId] || pendingReconnect[tabId] || deferredSshSessions[tabId]
  const hasReconnectableSession = (tab: { id: string; ptyId: string | null }): boolean =>
    hasLivePty(tab.id) || (!tab.ptyId && Boolean(restoredSessionId(tab.id)))

  const activeWorktreeIdsOnShutdown = Object.entries(tabsByWorktree)
    .filter(([, tabs]) => tabs.some(hasReconnectableSession))
    .map(([worktreeId]) => worktreeId)

  if (!hasAnySshRepo(snapshot.repos)) {
    return {
      activeWorktreeIdsOnShutdown,
      remoteSessionIdsByTabId: undefined
    }
  }
  const repoById = getIndexedRepoMap(snapshot.repos)
  const worktreeRepoIdById = getIndexedLastWorktreeRepoId(snapshot.worktreesByRepo)

  // Derive reconnect targets locally with preindexed ownership; fragile synchronous IPC can drop under shutdown pressure, while per-tab catalog rescans delay quit.
  const remoteSessionIdsByTabId: Record<string, string> = {}
  for (const [worktreeId, tabs] of Object.entries(tabsByWorktree)) {
    // Cold-start SSH listings can be absent; the composite worktree id still names its repo.
    const repo = repoById.get(
      worktreeRepoIdById.get(worktreeId) ?? getRepoIdFromWorktreeId(worktreeId)
    )
    // Legacy connectionId and ssh:<target> ownership both name an SSH repo.
    if (!repo || !getRepoSshConnectionId(repo)) {
      continue
    }
    for (const tab of tabs) {
      if (!hasReconnectableSession(tab)) {
        continue
      }
      const sessionId = tab.ptyId || restoredSessionId(tab.id)
      if (sessionId) {
        remoteSessionIdsByTabId[tab.id] = sessionId
      }
    }
  }

  return {
    activeWorktreeIdsOnShutdown,
    remoteSessionIdsByTabId:
      Object.keys(remoteSessionIdsByTabId).length > 0 ? remoteSessionIdsByTabId : undefined
  }
}

export function buildWorkspaceSessionPayload(
  fullSnapshot: WorkspaceSessionSnapshot,
  options?: SavedTitleOptions & { keepsPairedDesktopTabs?: boolean }
): WorkspaceSessionState {
  const snapshot = withoutUnsavedBrowserTabs(fullSnapshot, options)
  const terminalSessionData = buildTerminalSessionData(snapshot)

  const payload = {
    activeRepoId: snapshot.activeRepoId,
    activeWorkspaceKey: savedWorkspaceKey(snapshot.activeWorkspaceKey),
    activeWorkspaceExecutionHostId: snapshot.activeWorkspaceExecutionHostId,
    activeWorktreeId: snapshot.activeWorktreeId,
    activeTabId: snapshot.activeTabId,
    tabsByWorktree: buildSanitizedTabsByWorktree(snapshot.tabsByWorktree, options),
    terminalLayoutsByTabId: snapshot.terminalLayoutsByTabId,
    localOnlyScrollbackByTabId: snapshot.localOnlyScrollbackByTabId,
    // Why: session:set fully replaces the persisted object, so dropping this silently disables eager terminal reconnect on restart.
    activeWorktreeIdsOnShutdown: terminalSessionData.activeWorktreeIdsOnShutdown,
    activeTabIdByWorktree: snapshot.activeTabIdByWorktree,
    ...buildEditorSessionData(
      snapshot.openFiles,
      snapshot.editorDrafts,
      snapshot.markdownFrontmatterVisible,
      snapshot.activeFileIdByWorktree,
      snapshot.activeTabTypeByWorktree,
      snapshot.strandedEditorDrafts
    ),
    ...buildBrowserSessionData(
      snapshot.browserTabsByWorktree,
      snapshot.browserPagesByWorkspace,
      snapshot.activeBrowserTabIdByWorktree,
      snapshot.remoteBrowserPageHandlesByPageId,
      snapshot.browserAnnotationsByPageId
    ),
    // Why: enforce the history storage cap here so stale renderer state can't make every write stringify an oversized legacy array.
    browserUrlHistory: normalizeBrowserHistoryEntries(snapshot.browserUrlHistory),
    workspaceDocHistory: normalizeWorkspaceDocHistoryEntries(snapshot.workspaceDocHistory ?? []),
    // Why: persist only layouts backed by real tabs so a reload can't restore a blank split pane from the split-before-tab midpoint.
    ...withShownTabLabels(buildPersistedUnifiedTabSessionData(snapshot), options),
    activeConnectionIdsAtShutdown: buildActiveConnectionIdsAtShutdown(
      snapshot,
      terminalSessionData.remoteSessionIdsByTabId ?? null
    ),
    remoteSessionIdsByTabId: terminalSessionData.remoteSessionIdsByTabId,
    // Why: omit when empty so builds that never stamped focus-recency don't bloat the payload.
    lastVisitedAtByWorktreeId: buildLastVisitedAtByWorktreeId(snapshot),
    defaultTerminalTabsAppliedByWorktreeId:
      snapshot.defaultTerminalTabsAppliedByWorktreeId &&
      Object.keys(snapshot.defaultTerminalTabsAppliedByWorktreeId).length > 0
        ? snapshot.defaultTerminalTabsAppliedByWorktreeId
        : undefined,
    ...buildSleepingAgentSessionData(snapshot),
    ...pickCloseIntents(snapshot)
  }

  return pruneLocalTerminalScrollbackBuffers(payload, snapshot.repos)
}
