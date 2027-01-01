import { editorPlacementIntent } from '../tabs/editor-placement-intent'
import type { EditorSlice } from '../types/editor-slice'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { createUntitledFileInActiveWorkspace } from '../opening/untitled-file-creation'
import type { OpenFile } from '../types/open-file'
import { resolveMarkdownPreviewTarget } from '../file-ids/editor-file-ids'
import {
  buildEditorActiveResult,
  resolveEditorLinkOpenPlacement
} from '../tabs/editor-open-target-group'
import { isLiveLinkOpenGroup } from '@/lib/links/placement/link-open-intent'
import { openWorkspaceEditorItem } from '../tabs/workspace-editor-item'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { withPreviewEnded } from '../../tabs/tab-preview-flag'
import { previewEditorTabsOf } from '../tabs/editor-tab-layout-owner'
import {
  afterPendingEntityTabs,
  afterPendingGroupOpens,
  afterPendingTab,
  hasPendingEntityTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import {
  endsPreviewHere,
  promotePreviewTabsThroughLayoutOwner
} from '../../tabs/preview-tab-promotion'
import { replaceTabBuckets } from '../../../record-transitions/keyed-record-transitions'
import { createEditorFocusRequest } from '../focus/editor-focus-reveal'
import { inheritFileReadAuthority } from './markdown-preview-read-authority'
import { captureEditorFileOperationProvenance } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { normalizeMarkdownDefaultViewMode } from '#shared/editor/markdown/markdown-default-view-mode'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createMarkdownPreviewActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  EditorSlice,
  | 'openNewMarkdownInActiveWorkspace'
  | 'openMarkdownPreview'
  | 'makePreviewFilePermanent'
  | 'pinFile'
> {
  return {
    openNewMarkdownInActiveWorkspace: async (groupId, options) => {
      const skipTemplateSelection =
        normalizeMarkdownDefaultViewMode(get().settings?.markdownDefaultViewMode) === 'rich'
      const created = await createUntitledFileInActiveWorkspace(
        get,
        groupId,
        async (context) => {
          const mod = await loadChunkWithRetry(
            () => import('@/lib/editor/file-operations/create-untitled-markdown'),
            { reloadKey: 'markdown-preview-actions', canRecover: () => false }
          )
          const base = [
            context.worktreePath,
            context.worktreeId,
            context.connectionId,
            context.target
          ] as const
          if (skipTemplateSelection) {
            return options?.isCurrentRequest?.() === false
              ? null
              : mod.createUntitledMarkdownFile(...base, {
                  ...context,
                  isCurrentRequest: options?.isCurrentRequest
                })
          }
          return mod.createUntitledMarkdownFileWithTemplateSelection(
            ...base,
            context.operationProvenance,
            context.expectedSshConnectionGeneration,
            context.expectedSshTargetId,
            context.expectedExecutionHostId,
            context.assertOperationCurrent,
            options?.isCurrentRequest
          )
        },
        'Failed to create untitled markdown file.',
        options?.isCurrentRequest
      )
      if (created) {
        get().recordFeatureInteraction('markdown-file-created')
      }
      return created
    },
    openMarkdownPreview: (file, options) => {
      const initialState = get()
      const placementWorkspaceId = options?.placementWorkspaceId ?? file.worktreeId
      const intent = editorPlacementIntent(get, placementWorkspaceId)
      const resolvedRuntimeEnvironmentId =
        file.runtimeEnvironmentId === null
          ? null
          : (file.runtimeEnvironmentId ??
            initialState.settings?.activeRuntimeEnvironmentId?.trim() ??
            undefined)
      let capturedProvenance = file.operationProvenance
      if (!capturedProvenance && options?.executionHostId) {
        try {
          capturedProvenance = captureEditorFileOperationProvenance(
            initialState,
            file.worktreeId,
            resolvedRuntimeEnvironmentId,
            resolvedRuntimeEnvironmentId !== undefined,
            options.executionHostId
          )
        } catch {
          // Leave unset when ownership cannot yet be proven; read paths still fail closed.
        }
      }
      const previewFile = capturedProvenance
        ? { ...file, operationProvenance: capturedProvenance }
        : file
      const { id, sourceFileId } = resolveMarkdownPreviewTarget(
        initialState,
        previewFile,
        resolvedRuntimeEnvironmentId,
        options?.sourceFileId,
        options?.executionHostId
      )
      // A link open lands where an editor open of the same link would: beside its source, never over it.
      const linkIntent = options?.linkIntent
      const placement = linkIntent
        ? resolveEditorLinkOpenPlacement(
            initialState,
            placementWorkspaceId,
            linkIntent,
            id,
            'markdown-preview'
          )
        : null
      if (placement?.kind === 'refused') {
        return false
      }
      const targetGroupId =
        placement?.kind === 'group'
          ? placement.groupId
          : placement?.kind === 'split'
            ? (initialState.createEmptySplitGroup?.(
                placementWorkspaceId,
                placement.split.sourceGroupId,
                placement.split.splitDirection,
                { activate: false }
              ) ?? undefined)
            : options?.targetGroupId
      if (placement?.kind === 'split' && !targetGroupId) {
        return false
      }
      intent.register(id)
      const anchor = options?.anchor || undefined
      let previewRelativePath = file.relativePath
      set((s) => {
        const existing = s.openFiles.find((openFile) => openFile.id === id)
        // Why: with the source tab closed, a retarget keeps the authority the preview already reads with.
        const { externalSshTargetId, terminalArtifactGrantId, readOnly } = inheritFileReadAuthority(
          file,
          s.openFiles.find((openFile) => openFile.id === sourceFileId) ??
            s.openFiles.find((openFile) => openFile.id === id)
        )
        const source = s.openFiles.find((openFile) => openFile.id === sourceFileId)
        const operationProvenance =
          previewFile.externalSshTargetId !== undefined
            ? (previewFile.operationProvenance ?? source?.operationProvenance)
            : (existing?.operationProvenance ??
              previewFile.operationProvenance ??
              source?.operationProvenance)
        const runtimeEnvironmentId = resolvedRuntimeEnvironmentId
        const activeResult = buildEditorActiveResult(s, placementWorkspaceId, id)

        if (existing) {
          const isPathAlias = existing.filePath !== file.filePath
          const nextFilePath = isPathAlias ? existing.filePath : file.filePath
          const nextRelativePath = isPathAlias ? existing.relativePath : file.relativePath
          previewRelativePath = nextRelativePath
          // Why: a fresh grant means the file was re-resolved; cached bytes may predate it.
          const grantChanged =
            terminalArtifactGrantId !== undefined &&
            existing.terminalArtifactGrantId !== terminalArtifactGrantId
          const needsUpdate =
            existing.operationProvenance !== operationProvenance ||
            existing.relativePath !== nextRelativePath ||
            existing.filePath !== nextFilePath ||
            existing.language !== file.language ||
            existing.externalSshTargetId !== externalSshTargetId ||
            existing.terminalArtifactGrantId !== terminalArtifactGrantId ||
            existing.readOnly !== readOnly ||
            existing.markdownPreviewSourceFileId !== sourceFileId ||
            existing.markdownPreviewAnchor !== anchor ||
            existing.mode !== 'markdown-preview'
          return needsUpdate
            ? {
                openFiles: s.openFiles.map((openFile) =>
                  openFile.id === id
                    ? {
                        ...openFile,
                        filePath: nextFilePath,
                        relativePath: nextRelativePath,
                        worktreeId: file.worktreeId,
                        language: file.language,
                        runtimeEnvironmentId,
                        operationProvenance,
                        externalSshTargetId,
                        terminalArtifactGrantId,
                        readOnly,
                        ...(grantChanged
                          ? { fileContentReloadNonce: (openFile.fileContentReloadNonce ?? 0) + 1 }
                          : {}),
                        markdownPreviewSourceFileId: sourceFileId,
                        markdownPreviewAnchor: anchor,
                        mode: 'markdown-preview' as const
                      }
                    : openFile
                ),
                ...activeResult
              }
            : activeResult
        }

        const newFile: OpenFile = {
          id,
          filePath: file.filePath,
          relativePath: file.relativePath,
          worktreeId: file.worktreeId,
          language: file.language,
          isDirty: false,
          runtimeEnvironmentId,
          operationProvenance,
          externalSshTargetId,
          terminalArtifactGrantId,
          readOnly,
          markdownPreviewSourceFileId: sourceFileId,
          markdownPreviewAnchor: anchor,
          mode: 'markdown-preview'
        }

        return {
          openFiles: [...s.openFiles, newFile],
          ...activeResult
        }
      })
      // Why: a reentrant update may remove the chosen group after selection; never recreate it.
      if (
        linkIntent &&
        targetGroupId &&
        !isLiveLinkOpenGroup(get(), placementWorkspaceId, targetGroupId)
      ) {
        intent.finish(null)
        return false
      }
      const tabId = intent.finish(() =>
        openWorkspaceEditorItem(
          get(),
          id,
          placementWorkspaceId,
          `${previewRelativePath} (preview)`,
          'editor',
          false,
          targetGroupId
        )
      )
      if (options?.focusEditor && tabId) {
        // Before the wait: focus the user moves meanwhile must not count as where it began.
        const focusRequest = createEditorFocusRequest({
          fileId: id,
          worktreeId: file.worktreeId,
          viewStateId: tabId
        })
        afterPendingTab(tabId, (shownId) => {
          if (shownId !== null) {
            set({ pendingEditorFocusRequest: { ...focusRequest, viewStateId: shownId } })
          }
        })
      }
      if (linkIntent && targetGroupId) {
        // Like an editor link open: created and reused views land identically, with focus on them.
        get().focusGroup?.(placementWorkspaceId, targetGroupId)
      }
      if (placement?.kind === 'split' && targetGroupId) {
        // Why: main may answer with a tab another window shows, which never fills the split.
        afterPendingGroupOpens(targetGroupId, () =>
          get().closeEmptyGroup(placementWorkspaceId, targetGroupId)
        )
      }
      return true
    },

    makePreviewFilePermanent: (fileId, tabId) => {
      const promoted: Tab[] = []
      set((s) => {
        promoted.push(...previewEditorTabsOf(s.unifiedTabsByWorktree, fileId, tabId))

        let changed = false
        const openFiles = s.openFiles.map((file) => {
          if (file.id !== fileId || !file.isPreview) {
            return file
          }
          changed = true
          return { ...file, isPreview: undefined }
        })
        const replacements: [string, Tab[]][] = []
        for (const [worktreeId, tabs] of Object.entries(s.unifiedTabsByWorktree ?? {})) {
          let bucketChanged = false
          const nextTabs = tabs.map((tab) => {
            if (tab.entityId !== fileId || (tabId && tab.id !== tabId) || !tab.isPreview) {
              return tab
            }
            // Main's frame ends a preview main owns.
            if (!endsPreviewHere(s, worktreeId)) {
              return tab
            }
            bucketChanged = true
            return withPreviewEnded(tab)
          })
          if (bucketChanged) {
            changed = true
            replacements.push([worktreeId, nextTabs])
          }
        }
        const unifiedTabsByWorktree =
          replacements.length > 0
            ? replaceTabBuckets(s.unifiedTabsByWorktree ?? {}, replacements)
            : s.unifiedTabsByWorktree
        return changed ? { openFiles, unifiedTabsByWorktree } : s
      })
      // Main makes the preview tabs the user kept permanent.
      if (promoted.length > 0) {
        promotePreviewTabsThroughLayoutOwner(get(), set, promoted)
      }
      // A double click keeps a preview main has yet to draw, once its frame does.
      const worktreeId = get().openFiles.find((file) => file.id === fileId)?.worktreeId
      if (worktreeId && hasPendingEntityTab(worktreeId, fileId)) {
        // Tabs asked for above are not asked again, even after main answered (or refused) them.
        const asked = new Set(promoted.map((tab) => tab.id))
        afterPendingEntityTabs(worktreeId, fileId, () =>
          promotePreviewTabsThroughLayoutOwner(
            get(),
            set,
            previewEditorTabsOf(get().unifiedTabsByWorktree, fileId, tabId).filter(
              (tab) => !asked.has(tab.id)
            )
          )
        )
      }
    },

    pinFile: (fileId, tabId) => {
      get().makePreviewFilePermanent(fileId, tabId)
      const state = get()
      for (const tabs of Object.values(state.unifiedTabsByWorktree ?? {})) {
        for (const item of tabs) {
          if (item.entityId === fileId && (!tabId || item.id === tabId)) {
            state.pinTab?.(item.id)
          }
        }
      }
    }
  }
}
