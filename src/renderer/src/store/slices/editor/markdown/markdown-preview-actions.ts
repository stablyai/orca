import { createMarkdownPreviewTabActions } from './markdown-preview-tab-actions'
import { editorPlacementIntent } from '../tabs/editor-placement-intent'
import type { EditorGet, EditorSet } from '../types/editor-set-get'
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
import { afterPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { inheritFileReadAuthority } from './markdown-preview-read-authority'

export function createMarkdownPreviewActions(
  set: EditorSet,
  get: EditorGet
): Pick<
  EditorSlice,
  | 'openNewMarkdownInActiveWorkspace'
  | 'openMarkdownPreview'
  | 'makePreviewFilePermanent'
  | 'pinFile'
> {
  return {
    openNewMarkdownInActiveWorkspace: async (groupId) => {
      const created = await createUntitledFileInActiveWorkspace(
        get,
        groupId,
        async (context) => {
          const { createUntitledMarkdownFileWithTemplateSelection } = await loadChunkWithRetry(
            () => import('@/lib/editor/file-operations/create-untitled-markdown'),
            { reloadKey: 'markdown-preview-actions', canRecover: () => false }
          )
          return createUntitledMarkdownFileWithTemplateSelection(
            context.worktreePath,
            context.worktreeId,
            context.connectionId,
            context.target,
            context.operationProvenance,
            context.expectedSshConnectionGeneration,
            context.expectedSshTargetId,
            context.expectedExecutionHostId,
            context.assertOperationCurrent
          )
        },
        'Failed to create untitled markdown file.'
      )
      if (created) {
        get().recordFeatureInteraction('markdown-file-created')
      }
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
      const { id, sourceFileId } = resolveMarkdownPreviewTarget(
        initialState,
        file,
        resolvedRuntimeEnvironmentId,
        options?.sourceFileId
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
      try {
        set((s) => {
          const existing = s.openFiles.find((openFile) => openFile.id === id)
          // Why: with the source tab closed, a retarget keeps the authority the preview already reads with.
          const { externalSshTargetId, terminalArtifactGrantId, readOnly } =
            inheritFileReadAuthority(
              file,
              s.openFiles.find((openFile) => openFile.id === sourceFileId) ??
                s.openFiles.find((openFile) => openFile.id === id)
            )
          const source = s.openFiles.find((openFile) => openFile.id === sourceFileId)
          const operationProvenance =
            file.externalSshTargetId !== undefined
              ? (file.operationProvenance ?? source?.operationProvenance)
              : (existing?.operationProvenance ??
                file.operationProvenance ??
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
      } catch (error) {
        intent.finish(null)
        options?.onPlacementDecision?.('refused')
        throw error
      }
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
          targetGroupId,
          'focus',
          undefined,
          options?.onPlacementDecision,
          options?.markdownDropReadScope
        )
      )
      if (options?.onPlaced) {
        const onPlaced = options.onPlaced
        if (tabId) {
          afterPendingTab(tabId, onPlaced)
        } else {
          onPlaced(null)
        }
      }
      if (linkIntent && targetGroupId) {
        // Like an editor link open: created and reused views land identically, with focus on them.
        get().focusGroup?.(placementWorkspaceId, targetGroupId)
      }
      return true
    },

    ...createMarkdownPreviewTabActions(set, get)
  }
}
