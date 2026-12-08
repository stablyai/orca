import type { EditorGet, EditorSet } from '../types/editor-set-get'
import type { EditorSlice } from '../types/editor-slice'
import { isEditorTabContentType } from '../tabs/editor-tab-content-type'
import { openFileIndex } from '../tabs/workspace-editor-files'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import { withPreviewEnded } from '../../tabs/tab-preview-flag'
import { previewEditorTabsOf } from '../tabs/editor-tab-layout-owner'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import {
  endsPreviewHere,
  promotePreviewTabsThroughLayoutOwner
} from '../../tabs/preview-tab-promotion'
import {
  editorBufferOf,
  updateEditorBuffer,
  writeEditorBuffer
} from '../buffers/editor-buffer-record'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import { captureEditorFileOperationProvenance } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { isSameEditorFileOperationIdentity } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { editorBufferSiblingViewIds } from '../buffers/editor-buffer-views'
import { replaceTabBuckets } from '../../../record-transitions/keyed-record-transitions'
import type { AppState } from '../../../types'

function withoutKeys<T>(record: Record<string, T>, keys: readonly string[]): Record<string, T> {
  const next = { ...record }
  for (const key of keys) {
    delete next[key]
  }
  return next
}

function endPreviewTabsOfFile(s: AppState, fileId: string): AppState['unifiedTabsByWorktree'] {
  const replacements: [string, Tab[]][] = []
  for (const [worktreeId, tabs] of Object.entries(s.unifiedTabsByWorktree ?? {})) {
    let bucketChanged = false
    const nextTabs = tabs.map((tab) => {
      if (
        tab.entityId !== fileId ||
        !isEditorTabContentType(tab.contentType) ||
        // Switch point: main's frame ends a preview main owns.
        !endsPreviewHere(s, worktreeId)
      ) {
        return tab
      }
      bucketChanged = true
      return withPreviewEnded(tab)
    })
    if (bucketChanged) {
      replacements.push([worktreeId, nextTabs])
    }
  }
  return replacements.length > 0
    ? replaceTabBuckets(s.unifiedTabsByWorktree ?? {}, replacements)
    : s.unifiedTabsByWorktree
}

export function createOpenFileMutations(
  set: EditorSet,
  get: EditorGet
): Pick<
  EditorSlice,
  | 'setActiveFile'
  | 'acquireEditorFileOperationProvenance'
  | 'markFileDirty'
  | 'setExternalMutation'
  | 'setLastKnownDiskSignature'
  | 'setTerminalArtifactGrant'
  | 'clearSelfMoveEcho'
  | 'clearUntitled'
> {
  return {
    acquireEditorFileOperationProvenance: (file, selected) => {
      let captured: ReturnType<EditorSlice['acquireEditorFileOperationProvenance']> | undefined
      set((state) => {
        const live = state.openFiles.find((candidate) => candidate.id === file.id)
        if (!live || !isSameEditorFileOperationIdentity(file, live)) {
          throw new Error(
            "Couldn't verify which host owns this file. Reopen the file after the connection settles."
          )
        }
        const provenance =
          live.operationProvenance ??
          selected ??
          captureEditorFileOperationProvenance(
            state,
            live.worktreeId,
            live.runtimeEnvironmentId,
            live.runtimeEnvironmentId !== undefined
          )
        const accepted = { ...live, operationProvenance: provenance }
        captured = accepted
        return live.operationProvenance
          ? state
          : {
              openFiles: state.openFiles.map((candidate) =>
                candidate === live ? accepted : candidate
              )
            }
      })
      if (!captured) {
        throw new Error('File owner is unavailable.')
      }
      return captured
    },
    setActiveFile: (fileId, targetWorktreeId) => {
      // The id index is shared with tab rendering, so activation never walks every open file.
      const file = openFileIndex(get().openFiles).get(fileId)
      if (!file) {
        return
      }
      set((s) => {
        const worktreeId = file.worktreeId
        // Floating/background activation stays workspace-local or violates agent-auto-ack’s global-selection invariant.
        const scopeWorktreeId = targetWorktreeId ?? worktreeId ?? s.activeWorktreeId
        return {
          ...(scopeWorktreeId === s.activeWorktreeId ? { activeFileId: fileId } : {}),
          activeFileIdByWorktree: scopeWorktreeId
            ? { ...s.activeFileIdByWorktree, [scopeWorktreeId]: fileId }
            : s.activeFileIdByWorktree
        }
      })
      const state = get()
      const worktreeId = targetWorktreeId ?? file.worktreeId ?? state.activeWorktreeId
      if (!worktreeId) {
        return
      }
      const groupId =
        state.activeGroupIdByWorktree?.[worktreeId] ?? state.groupsByWorktree?.[worktreeId]?.[0]?.id
      if (!groupId) {
        return
      }
      const item =
        state.findTabForEntityInGroup?.(worktreeId, groupId, fileId, 'editor') ??
        state.findTabForEntityInGroup?.(worktreeId, groupId, fileId, 'diff') ??
        state.findTabForEntityInGroup?.(worktreeId, groupId, fileId, 'conflict-review')
      if (item) {
        state.activateTab?.(item.id, { worktreeId })
      }
    },

    markFileDirty: (fileId, dirty, opts) => {
      const promoted: Tab[] = []
      set((s) => {
        // Per-keystroke openFiles rebuilds caused typing lag; preserve no-op identity.
        const file = s.openFiles.find((f) => f.id === fileId)
        if (!file) {
          return s
        }
        // Why: read-only tabs can never become dirty; hard no-op any stray change/save callback that reached here.
        if (
          (file.readOnly === true || file.csvPreviewOnly === true) &&
          (dirty || opts?.written !== true)
        ) {
          return s
        }
        const buffer = editorBufferOf(s, file)
        const needsPreviewClear = dirty && file.isPreview
        // Clear disk-equal drafts from clean tabs or shared models can restore stale text; keep differing Markdown whitespace as real unsaved edits.
        const draft = s.editorDrafts[fileId]
        const dropDraft =
          !dirty &&
          draft !== undefined &&
          (buffer.lastKnownDiskSignature === undefined ||
            getDiskBaselineSignature(draft) === buffer.lastKnownDiskSignature)
        if (
          buffer.isDirty === dirty &&
          file.isDirty === dirty &&
          !needsPreviewClear &&
          !dropDraft
        ) {
          return s
        }
        if (ORCA_LAYOUT_OWNER_IS_MAIN && needsPreviewClear) {
          promoted.push(...previewEditorTabsOf(s.unifiedTabsByWorktree, fileId))
        }
        return {
          ...writeEditorBuffer(
            s,
            fileId,
            { isDirty: dirty },
            needsPreviewClear ? { isPreview: undefined } : undefined
          ),
          // Why every view: views of one record share one draft.
          ...(dropDraft
            ? { editorDrafts: withoutKeys(s.editorDrafts, editorBufferSiblingViewIds(s, fileId)) }
            : {}),
          ...(needsPreviewClear
            ? {
                unifiedTabsByWorktree: endPreviewTabsOfFile(s, fileId)
              }
            : {})
        }
      })
      // Switch point: main makes the edited preview tabs permanent.
      if (ORCA_LAYOUT_OWNER_IS_MAIN && promoted.length > 0) {
        promotePreviewTabsThroughLayoutOwner(get(), set, promoted)
      }
    },

    setExternalMutation: (fileId, mutation) =>
      set((s) => updateEditorBuffer(s, fileId, { externalMutation: mutation ?? undefined })),

    setLastKnownDiskSignature: (fileId, signature) =>
      set((s) => updateEditorBuffer(s, fileId, { lastKnownDiskSignature: signature })),

    // Why: never touches readOnly, which also guards transcripts and keeps dirty drafts out of sessions.
    setTerminalArtifactGrant: (fileId, grantId) =>
      set((s) => ({
        openFiles: s.openFiles.map((f) =>
          f.id === fileId && f.terminalArtifactGrantId !== grantId
            ? { ...f, terminalArtifactGrantId: grantId }
            : f
        )
      })),

    clearSelfMoveEcho: (fileId) =>
      set((s) => {
        const file = s.openFiles.find((f) => f.id === fileId)
        if (!file?.pendingSelfMoveEcho) {
          return s
        }
        return {
          openFiles: s.openFiles.map((f) =>
            f.id === fileId ? { ...f, pendingSelfMoveEcho: undefined } : f
          )
        }
      }),
    clearUntitled: (fileId) => {
      const target = ORCA_LAYOUT_OWNER_IS_MAIN
        ? get().openFiles.find((f) => f.id === fileId)
        : undefined
      set((s) => ({
        openFiles: s.openFiles.map((f) =>
          f.id === fileId
            ? {
                ...f,
                isUntitled: undefined,
                ...(ORCA_LAYOUT_OWNER_IS_MAIN ? { deleteUntouchedOnClose: undefined } : {})
              }
            : f
        )
      }))
      // Switch point: teach main's layout model that Keep name cleared untitled status.
      if (ORCA_LAYOUT_OWNER_IS_MAIN && target?.isUntitled === true) {
        const keep = (): void => {}
        sendLayoutApply(
          get(),
          target.worktreeId,
          { type: 'clearEditorFileUntitled', fileId },
          { apply: keep, asToday: keep }
        )
      }
    }
  }
}
