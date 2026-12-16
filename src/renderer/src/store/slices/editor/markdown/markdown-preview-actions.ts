import { editorPlacementIntent } from '../tabs/editor-placement-intent'
import type { EditorGet, EditorSet } from '../types/editor-set-get'
import type { EditorSlice } from '../types/editor-slice'
import { createUntitledMarkdownFileWithTemplateSelection } from '@/lib/editor/file-operations/create-untitled-markdown'
import { createUntitledFileInActiveWorkspace } from '../opening/untitled-file-creation'
import type { OpenFile } from '../types/open-file'
import { resolveMarkdownPreviewTarget } from '../file-ids/editor-file-ids'
import {
  buildEditorActiveResult,
  resolveEditorLinkOpenPlacement
} from '../tabs/editor-open-target-group'
import { isLiveLinkOpenGroup } from '@/lib/links/placement/link-open-intent'
import { openWorkspaceEditorItem } from '../tabs/workspace-editor-item'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { withPreviewEnded } from '../../tabs/tab-preview-flag'
import { previewEditorTabsOf } from '../tabs/editor-tab-layout-owner'
import {
  afterPendingEntityTabs,
  afterPendingTab,
  hasPendingEntityTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import {
  endsPreviewHere,
  promotePreviewTabsThroughLayoutOwner
} from '../../tabs/preview-tab-promotion'
import { replaceTabBuckets } from '../../../record-transitions/keyed-record-transitions'

type FileReadAuthority = Pick<
  OpenFile,
  'externalSshTargetId' | 'terminalArtifactGrantId' | 'readOnly'
>

/** A preview reads its source's file, so it must read with the same host, grant and client-local flag (#31034). */
function inheritFileReadAuthority(
  file: FileReadAuthority,
  source: FileReadAuthority | undefined
): FileReadAuthority {
  return {
    externalSshTargetId: file.externalSshTargetId ?? source?.externalSshTargetId,
    terminalArtifactGrantId: file.terminalArtifactGrantId ?? source?.terminalArtifactGrantId,
    readOnly: file.readOnly === true || source?.readOnly === true ? true : undefined
  }
}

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
        (context) =>
          createUntitledMarkdownFileWithTemplateSelection(
            context.worktreePath,
            context.worktreeId,
            context.connectionId,
            context.target,
            context.operationProvenance,
            context.expectedSshConnectionGeneration,
            context.expectedSshTargetId,
            context.expectedExecutionHostId,
            context.assertOperationCurrent
          ),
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
      const split = placement?.kind === 'split' ? placement.split : undefined
      const targetGroupId =
        placement?.kind === 'group' ? placement.groupId : split ? undefined : options?.targetGroupId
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
      // Why: a reentrant update may remove the chosen group after selection; never recreate it.
      const requiredGroupId = split?.sourceGroupId ?? targetGroupId
      if (
        linkIntent &&
        requiredGroupId &&
        !isLiveLinkOpenGroup(get(), placementWorkspaceId, requiredGroupId)
      ) {
        intent.finish(null)
        return false
      }
      const viewStateId = intent.finish(() =>
        openWorkspaceEditorItem(
          get(),
          id,
          placementWorkspaceId,
          `${previewRelativePath} (preview)`,
          'editor',
          false,
          targetGroupId,
          undefined,
          undefined,
          split
        )
      )
      if (!viewStateId) {
        return false
      }
      if (linkIntent && (targetGroupId || split)) {
        afterPendingTab(viewStateId, (shownId) => {
          const groupId =
            shownId === null
              ? undefined
              : ((get().unifiedTabsByWorktree?.[placementWorkspaceId] ?? []).find(
                  (tab) => tab.id === shownId && tab.entityId === id
                )?.groupId ?? targetGroupId)
          if (groupId) {
            // Like an editor link open: created and reused views land identically, with focus on them.
            get().focusGroup?.(placementWorkspaceId, groupId)
          }
        })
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
