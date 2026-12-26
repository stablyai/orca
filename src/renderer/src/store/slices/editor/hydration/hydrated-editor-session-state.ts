import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import type { WorkspaceVisibleTabType } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import type { AppState } from '../../../types'
import {
  restorableEditorFiles,
  withoutDraftsOfWorkspaces
} from '@/lib/workspace/persistence/stranded-editor-drafts'
import { unsavedDraftFiles } from '../../../../../../shared/workspace-session/repeated-editor-files'
import { isMarkdownPreviewTab } from '../../../../../../shared/workspace-layout/editor-tabs/markdown-preview-file-id'
import type { OpenFile } from '../types/open-file'
import { reconcileEditorBufferMembership } from '../buffers/editor-buffer-record'
import { buildEditorBufferViewIndex } from '../buffers/editor-buffer-views'
import { buildOwnedEditorFileId } from '../file-ids/editor-file-ids'
import { markdownPreviewSourceLinker } from '../file-ids/markdown-preview-source-links'
import { resolveHydratedEditorFileSelection } from '../file-ids/hydrated-editor-file-selection'
import { resolveHydratedEditorFrontmatter } from '../file-ids/hydrated-editor-frontmatter'
import {
  addEditorFileIdMigration,
  LegacyHydratedEditorFileIndex,
  shouldHydrateWithOwnedEditorFileId
} from '../file-ids/hydrated-editor-file-ids'
import {
  legacyPullRequestOwnerHost,
  buildRestoredPullRequestOpenFile,
  pullRequestTabWorktreeId
} from '../tabs/editor-tab-content-type'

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
  const openFilesByWorktree = session.openFilesByWorktree ?? {}
  const persistedActiveFileIdByWorktree = session.activeFileIdByWorktree ?? {}
  const persistedActiveTabTypeByWorktree = session.activeTabTypeByWorktree ?? {}
  const persistedMarkdownFrontmatterVisible = session.markdownFrontmatterVisible ?? {}

  const replaceKeys = scoped?.replaceWorkspaceKeys ?? null
  const keptOpenFiles = replaceKeys
    ? scoped!.current.openFiles.filter((file) => !replaceKeys.has(file.worktreeId))
    : []
  const keptFileIds = new Set(keptOpenFiles.map((file) => file.id))
  const openFiles: OpenFile[] = [...keptOpenFiles]
  const editorDrafts: Record<string, string> = replaceKeys
    ? Object.fromEntries(
        Object.entries(scoped!.current.editorDrafts).filter(([id]) => keptFileIds.has(id))
      )
    : {}
  const strandedEditorDrafts = replaceKeys
    ? withoutDraftsOfWorkspaces(scoped!.current.strandedEditorDrafts, replaceKeys)
    : {}
  const usedOpenFileIds = new Set<string>(keptFileIds)
  const legacyFileIndex = new LegacyHydratedEditorFileIndex()
  const editorFileIdMigrationsByWorktree: Record<string, Map<string, string>> = {}
  const tabEntityIdsByWorktree = new Map<string, ReadonlySet<string>>()
  const savedTabEntityIds = (worktreeId: string): ReadonlySet<string> => {
    let ids = tabEntityIdsByWorktree.get(worktreeId)
    if (!ids) {
      ids = new Set((session.unifiedTabs?.[worktreeId] ?? []).map((tab) => tab.entityId))
      tabEntityIdsByWorktree.set(worktreeId, ids)
    }
    return ids
  }
  for (const [worktreeId, files] of Object.entries(openFilesByWorktree)) {
    if (replaceKeys && !replaceKeys.has(worktreeId)) {
      continue
    }
    if (!validWorktreeIds.has(worktreeId)) {
      // Why: unsaved text is never dropped automatically; keep it for recovery and later saves.
      const drafts = movedOwnerKeys.has(worktreeId) ? [] : unsavedDraftFiles(files)
      if (drafts.length > 0) {
        strandedEditorDrafts[worktreeId] = drafts
      }
      continue
    }
    const { restoredFiles, drafts } = restorableEditorFiles(
      files,
      session.unifiedTabs?.[worktreeId]
    )
    if (drafts.length > 0) {
      strandedEditorDrafts[worktreeId] = drafts
    }
    for (const pf of restoredFiles) {
      const legacyId = legacyFileIndex.resolve(pf, worktreeId)
      // Floating/runtime IDs must survive peers disappearing; collision-derived IDs drift when other paths close.
      const ownedId = buildOwnedEditorFileId(pf.filePath, worktreeId, pf.runtimeEnvironmentId)
      const id =
        shouldHydrateWithOwnedEditorFileId(worktreeId, pf.runtimeEnvironmentId) ||
        usedOpenFileIds.has(pf.filePath) ||
        // Why: a tab Orca moved to the workspace owning its file names it by its owned id.
        savedTabEntityIds(worktreeId).has(ownedId)
          ? ownedId
          : pf.filePath
      // Schema permits duplicate owner/path tuples; restore only one or owned IDs collide.
      if (usedOpenFileIds.has(id)) {
        continue
      }
      usedOpenFileIds.add(id)
      // Remap legacy collision-derived IDs, not paths; path keys collapse local/runtime twins onto the last owner.
      addEditorFileIdMigration(editorFileIdMigrationsByWorktree, worktreeId, legacyId, id)
      legacyFileIndex.add({
        id: legacyId,
        filePath: pf.filePath,
        worktreeId,
        runtimeEnvironmentId: pf.runtimeEnvironmentId
      })
      // Restore logs clean, ignoring persisted dirty/draft/baseline so read-only tabs cannot become writable.
      const isReadOnly = pf.readOnly === true
      if (!isReadOnly && pf.dirtyDraftContent !== undefined) {
        editorDrafts[id] = pf.dirtyDraftContent
      }
      openFiles.push({
        id,
        filePath: pf.filePath,
        relativePath: pf.relativePath,
        worktreeId,
        // Why: re-detect language on hydrate — older sessions stored ids from before extensions like .ipynb were supported.
        language: detectLanguage(pf.relativePath || pf.filePath),
        isDirty: !isReadOnly && pf.dirtyDraftContent !== undefined,
        isPreview: pf.isPreview,
        runtimeEnvironmentId: pf.runtimeEnvironmentId,
        mirroredFromRuntimeSession: pf.mirroredFromRuntimeSession,
        externalSshTargetId: pf.externalSshTargetId,
        ...(pf.fromProjectMove ? { fromProjectMove: true } : {}),
        ...(isReadOnly ? { readOnly: true } : {}),
        ...(isReadOnly && pf.liveTail === true ? { liveTail: true } : {}),
        ...(pf.isUntitled === true
          ? { isUntitled: true, deleteUntouchedOnClose: pf.deleteUntouchedOnClose }
          : {}),
        lastKnownDiskSignature: isReadOnly ? undefined : pf.lastKnownDiskSignature,
        mode: 'edit'
      })
    }
  }

  const placedTabFileIdsByWorkspace = new Map<string, Set<string>>()
  for (const [worktreeId, tabs] of Object.entries(session.unifiedTabs ?? {})) {
    if ((replaceKeys && !replaceKeys.has(worktreeId)) || !validWorktreeIds.has(worktreeId)) {
      continue
    }
    for (const tab of tabs) {
      if (tab.contentType !== 'pull-request' && !isMarkdownPreviewTab(tab)) {
        continue
      }
      const placed = placedTabFileIdsByWorkspace.get(worktreeId) ?? new Set<string>()
      placed.add(tab.entityId)
      placedTabFileIdsByWorkspace.set(worktreeId, placed)
      // A preview keeps its place here; main's first frame brings its file.
      if (tab.contentType !== 'pull-request' || usedOpenFileIds.has(tab.entityId)) {
        continue
      }
      const ownerWorktreeId = pullRequestTabWorktreeId(tab.entityId, worktreeId)
      usedOpenFileIds.add(tab.entityId)
      openFiles.push(
        buildRestoredPullRequestOpenFile(
          tab.entityId,
          ownerWorktreeId,
          tab.label,
          tab.sourceControlOwnerHostId ??
            (ownerWorktreeId === worktreeId
              ? legacyPullRequestOwnerHost(tab.executionHostId)
              : undefined)
        )
      )
    }
  }

  const {
    activeFileId: selectedActiveFileId,
    activeFileIdByWorktree: selectedActiveFileIdByWorktree
  } = resolveHydratedEditorFileSelection({
    openFiles,
    validWorktreeIds,
    activeWorktreeId,
    persistedActiveFileIds: persistedActiveFileIdByWorktree,
    migrations: editorFileIdMigrationsByWorktree
  })
  const filteredActiveFileIdByWorktree = { ...selectedActiveFileIdByWorktree }
  for (const [worktreeId, placedIds] of placedTabFileIdsByWorkspace) {
    const persisted = persistedActiveFileIdByWorktree[worktreeId]
    if (persisted && placedIds.has(persisted)) {
      filteredActiveFileIdByWorktree[worktreeId] = persisted
    }
  }
  const nextActiveFileId =
    (activeWorktreeId ? filteredActiveFileIdByWorktree[activeWorktreeId] : undefined) ??
    selectedActiveFileId
  const activeTabType: WorkspaceVisibleTabType =
    activeWorktreeId && persistedActiveTabTypeByWorktree[activeWorktreeId]
      ? persistedActiveTabTypeByWorktree[activeWorktreeId]
      : 'terminal'

  const filteredActiveTabTypeByWorktree = Object.fromEntries(
    Object.entries(persistedActiveTabTypeByWorktree).filter(([wId, tabType]) => {
      if (!validWorktreeIds.has(wId)) {
        return false
      }
      if (tabType !== 'editor') {
        return true
      }
      // Why: an "editor" marker is valid only if the worktree restored a concrete active file; otherwise it's a stale marker.
      return Boolean(filteredActiveFileIdByWorktree[wId])
    })
  )

  const nextActiveFileIdByWorktree = replaceKeys
    ? replaceRecordKeys(
        scoped!.current.activeFileIdByWorktree,
        filteredActiveFileIdByWorktree,
        replaceKeys
      )
    : filteredActiveFileIdByWorktree
  const nextActiveTabTypeByWorktree = replaceKeys
    ? replaceRecordKeys(
        scoped!.current.activeTabTypeByWorktree,
        filteredActiveTabTypeByWorktree,
        replaceKeys
      )
    : filteredActiveTabTypeByWorktree
  const preserveActive =
    Boolean(replaceKeys) &&
    (Boolean(scoped?.preserveActiveSelection) ||
      !activeWorktreeId ||
      !replaceKeys!.has(activeWorktreeId))
  // Why: transient diff/conflict surfaces aren't restored, so clear a stale "editor" marker and fall back to terminal.
  const nextActiveTabType =
    nextActiveFileId || activeTabType !== 'editor' ? activeTabType : 'terminal'
  const resolvedActiveFileId = preserveActive ? scoped!.current.activeFileId : nextActiveFileId
  const resolvedActiveTabType = preserveActive ? scoped!.current.activeTabType : nextActiveTabType
  const hydratedFrontmatter = resolveHydratedEditorFrontmatter(
    persistedMarkdownFrontmatterVisible,
    usedOpenFileIds,
    editorFileIdMigrationsByWorktree
  )
  const markdownFrontmatterVisible = replaceKeys
    ? {
        ...Object.fromEntries(
          Object.entries(scoped!.current.markdownFrontmatterVisible).filter(([id]) =>
            keptFileIds.has(id)
          )
        ),
        ...hydratedFrontmatter
      }
    : hydratedFrontmatter

  // Why own records: the record middleware joins restored views once their identities resolve.
  const viewIndex = buildEditorBufferViewIndex(openFiles, (file) => file.id)
  const priorBuffers = replaceKeys ? scoped!.current.editorBuffers : {}
  const nextDetached = replaceKeys
    ? Object.fromEntries(
        Object.entries(scoped!.current.editorBufferDetached).filter(([id]) => keptFileIds.has(id))
      )
    : {}
  return {
    state: {
      openFiles: openFiles.map(markdownPreviewSourceLinker(openFiles)),
      // Why fresh: a restored tab's buffer state comes from the session, not a same-id tab it replaces.
      editorBuffers: reconcileEditorBufferMembership(priorBuffers, openFiles, viewIndex),
      ...viewIndex,
      editorBufferDetached: nextDetached,
      editorDrafts,
      markdownFrontmatterVisible,
      activeFileId: resolvedActiveFileId,
      activeFileIdByWorktree: nextActiveFileIdByWorktree,
      activeTabType: resolvedActiveTabType,
      activeTabTypeByWorktree: nextActiveTabTypeByWorktree,
      strandedEditorDrafts
    },
    editorFileIdMigrationsByWorktree
  }
}
