import type { WorkspaceVisibleTabType } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import type { AppState } from '../../../types'
import { reconcileEditorBufferMembership } from '../buffers/editor-buffer-record'
import { buildEditorBufferViewIndex } from '../buffers/editor-buffer-views'
import { markdownPreviewSourceLinker } from '../file-ids/markdown-preview-source-links'
import { resolveHydratedEditorFileSelection } from '../file-ids/hydrated-editor-file-selection'
import { resolveHydratedEditorFrontmatter } from '../file-ids/hydrated-editor-frontmatter'
import {
  keepUnreplacedFiles,
  restorePullRequestFiles,
  restoreSavedEditorFiles,
  type RestoredFiles,
  type SessionRestoreScope
} from './restored-session-files'

export type HydratedEditorSessionState = Pick<
  AppState,
  | 'openFiles'
  | 'editorBuffers'
  | 'editorBufferIdOf'
  | 'editorBufferViews'
  | 'editorBufferDetached'
  | 'editorDrafts'
  | 'markdownFrontmatterVisible'
  | 'activeFileId'
  | 'activeFileIdByWorktree'
  | 'activeTabType'
  | 'activeTabTypeByWorktree'
  | 'strandedEditorDrafts'
>

type ScopedEditorHydration = {
  readonly current: Pick<
    AppState,
    | 'openFiles'
    | 'editorBuffers'
    | 'editorBufferDetached'
    | 'editorDrafts'
    | 'markdownFrontmatterVisible'
    | 'activeFileId'
    | 'activeFileIdByWorktree'
    | 'activeTabType'
    | 'activeTabTypeByWorktree'
    | 'strandedEditorDrafts'
  >
  readonly replaceWorkspaceKeys: ReadonlySet<string>
  readonly preserveActiveSelection?: boolean
}

function replaceRecordKeys<T>(
  current: Record<string, T>,
  hydrated: Record<string, T>,
  replaceKeys: ReadonlySet<string>
): Record<string, T> {
  return {
    ...Object.fromEntries(Object.entries(current).filter(([key]) => !replaceKeys.has(key))),
    ...Object.fromEntries(Object.entries(hydrated).filter(([key]) => replaceKeys.has(key)))
  }
}

/** Restore editor state with per-workspace file rekeys; use current activeWorktreeId because workspace hydration may already have invalidated it. */
export function buildHydratedEditorSessionState(
  session: WorkspaceSessionState,
  validWorktreeIds: ReadonlySet<string>,
  activeWorktreeId: string | null,
  /** Owners whose editors moved to another host: not stranded here. */
  movedOwnerKeys: ReadonlySet<string> = new Set(),
  scoped?: ScopedEditorHydration
): {
  state: HydratedEditorSessionState
  editorFileIdMigrationsByWorktree: Record<string, Map<string, string>>
} {
  const replaceKeys = scoped?.replaceWorkspaceKeys ?? null
  const restored: RestoredFiles = scoped
    ? keepUnreplacedFiles(scoped.current, scoped.replaceWorkspaceKeys)
    : {
        openFiles: [],
        fileIds: new Set(),
        editorDrafts: {},
        strandedEditorDrafts: {},
        fileIdMigrationsByWorktree: {}
      }
  const keptFileIds: ReadonlySet<string> = new Set(restored.fileIds)
  const scope: SessionRestoreScope = { session, validWorktreeIds, replaceKeys }
  restoreSavedEditorFiles(scope, movedOwnerKeys, restored)
  const placedTabFileIdsByWorkspace = restorePullRequestFiles(scope, restored)

  const restoredSelection = restoreActiveSelection(
    scope,
    activeWorktreeId,
    restored,
    placedTabFileIdsByWorkspace
  )
  const hydratedFrontmatter = resolveHydratedEditorFrontmatter(
    session.markdownFrontmatterVisible ?? {},
    restored.fileIds,
    restored.fileIdMigrationsByWorktree
  )
  const keptOnly = <T>(record: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(record).filter(([id]) => keptFileIds.has(id)))

  const { openFiles } = restored
  // Why own records: the record middleware joins restored views once their identities resolve.
  const viewIndex = buildEditorBufferViewIndex(openFiles, (file) => file.id)
  return {
    state: {
      openFiles: openFiles.map(markdownPreviewSourceLinker(openFiles)),
      // Why fresh: a restored tab's buffer state comes from the session, not a same-id tab it replaces.
      editorBuffers: reconcileEditorBufferMembership(
        scoped?.current.editorBuffers ?? {},
        openFiles,
        viewIndex
      ),
      ...viewIndex,
      editorBufferDetached: scoped ? keptOnly(scoped.current.editorBufferDetached) : {},
      editorDrafts: restored.editorDrafts,
      markdownFrontmatterVisible: scoped
        ? { ...keptOnly(scoped.current.markdownFrontmatterVisible), ...hydratedFrontmatter }
        : hydratedFrontmatter,
      ...(scoped
        ? mergeScopedSelection(scoped, restoredSelection, activeWorktreeId)
        : restoredSelection),
      strandedEditorDrafts: restored.strandedEditorDrafts
    },
    editorFileIdMigrationsByWorktree: restored.fileIdMigrationsByWorktree
  }
}

type ActiveEditorSelection = Pick<
  AppState,
  'activeFileId' | 'activeFileIdByWorktree' | 'activeTabType' | 'activeTabTypeByWorktree'
>

function restoreActiveSelection(
  { session, validWorktreeIds }: SessionRestoreScope,
  activeWorktreeId: string | null,
  restored: RestoredFiles,
  placedTabFileIdsByWorkspace: ReadonlyMap<string, ReadonlySet<string>>
): ActiveEditorSelection {
  const persistedFileIds = session.activeFileIdByWorktree ?? {}
  const persistedTabTypes = session.activeTabTypeByWorktree ?? {}
  const selected = resolveHydratedEditorFileSelection({
    openFiles: restored.openFiles,
    validWorktreeIds,
    activeWorktreeId,
    persistedActiveFileIds: persistedFileIds,
    migrations: restored.fileIdMigrationsByWorktree
  })
  const activeFileIdByWorktree = { ...selected.activeFileIdByWorktree }
  for (const [worktreeId, placedIds] of placedTabFileIdsByWorkspace) {
    const persisted = persistedFileIds[worktreeId]
    if (persisted && placedIds.has(persisted)) {
      activeFileIdByWorktree[worktreeId] = persisted
    }
  }
  const activeFileId =
    (activeWorktreeId ? activeFileIdByWorktree[activeWorktreeId] : undefined) ??
    selected.activeFileId
  const persistedTabType: WorkspaceVisibleTabType =
    (activeWorktreeId && persistedTabTypes[activeWorktreeId]) || 'terminal'
  return {
    activeFileId,
    activeFileIdByWorktree,
    // Why: transient diff/conflict surfaces aren't restored, so clear a stale "editor" marker and fall back to terminal.
    activeTabType: activeFileId || persistedTabType !== 'editor' ? persistedTabType : 'terminal',
    activeTabTypeByWorktree: Object.fromEntries(
      Object.entries(persistedTabTypes).filter(
        ([worktreeId, tabType]) =>
          validWorktreeIds.has(worktreeId) &&
          // Why: an "editor" marker is valid only if the worktree restored a concrete active file; otherwise it's a stale marker.
          (tabType !== 'editor' || Boolean(activeFileIdByWorktree[worktreeId]))
      )
    )
  }
}

/** Keeps the selections of workspaces the session does not replace. */
function mergeScopedSelection(
  { current, replaceWorkspaceKeys, preserveActiveSelection }: ScopedEditorHydration,
  restored: ActiveEditorSelection,
  activeWorktreeId: string | null
): ActiveEditorSelection {
  const preserveActive =
    preserveActiveSelection || !activeWorktreeId || !replaceWorkspaceKeys.has(activeWorktreeId)
  return {
    activeFileId: preserveActive ? current.activeFileId : restored.activeFileId,
    activeFileIdByWorktree: replaceRecordKeys(
      current.activeFileIdByWorktree,
      restored.activeFileIdByWorktree,
      replaceWorkspaceKeys
    ),
    activeTabType: preserveActive ? current.activeTabType : restored.activeTabType,
    activeTabTypeByWorktree: replaceRecordKeys(
      current.activeTabTypeByWorktree,
      restored.activeTabTypeByWorktree,
      replaceWorkspaceKeys
    )
  }
}
