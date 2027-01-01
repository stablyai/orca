import { noteUserFilePick } from '@/lib/workspace/activation/workspace-switch-user-act'
import { notifyEditorFileChosen } from './editor-file-chosen'
import { clearPendingFrameDrawnFollow } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-follow-intent'
import {
  isEditDroppedOnClose,
  unmarkDroppedEdits
} from '@/store/slices/editor/closing/edits-dropped-on-close'
import type { EditorSlice } from '../types/editor-slice'
import type { OpenFile } from '../types/open-file'
import { isEditorTabContentType } from '../tabs/editor-tab-content-type'
import { editorPlacementIndex, openFileIndex } from '../tabs/workspace-editor-files'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { omitStoredFields } from '#shared/workspace-layout/persistence/stored-record-fields'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { endsPreviewHere } from '../../tabs/preview-tab-promotion'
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
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'

function withoutKeys<T>(record: Record<string, T>, keys: readonly string[]): Record<string, T> {
  const next = { ...record }
  for (const key of keys) {
    delete next[key]
  }
  return next
}

function previewTabIdsOf(s: AppState, fileId: string): string[] {
  const { tabIdsByEntityId, tabById } = editorPlacementIndex(s.unifiedTabsByWorktree)
  return [...(tabIdsByEntityId.get(fileId) ?? [])].filter((id) => tabById.get(id)?.isPreview)
}

/** An edit or save no server frame answers makes the file's tabs this window's own, kept ones. */
function keepEditedTabsHere(
  s: AppState,
  { id: fileId, worktreeId: home, runtimeEnvironmentId }: OpenFile,
  edited: boolean
): AppState['unifiedTabsByWorktree'] {
  // A save ends no preview, and only a paired server's file can carry its mark.
  let workspaces: Iterable<string> = runtimeEnvironmentId ? [home] : []
  if (edited) {
    const placed = editorPlacementIndex(s.unifiedTabsByWorktree)
    const flagged = [...(placed.tabIdsByEntityId.get(fileId) ?? [])].some(
      (id) => placed.tabById.get(id)?.isPreview || placed.tabById.get(id)?.serverEntityId
    )
    workspaces = (flagged && placed.workspacesByEntityId.get(fileId)) || []
  }
  const replacements: [string, Tab[]][] = []
  const endsHere = (tab: Tab): boolean =>
    tab.entityId === fileId &&
    Boolean(tab.isPreview || tab.serverEntityId) &&
    isEditorTabContentType(tab.contentType)
  for (const worktreeId of workspaces) {
    const tabs = s.unifiedTabsByWorktree[worktreeId] ?? []
    // Main's frame ends a preview main owns.
    if (endsPreviewHere(s, worktreeId) && tabs.some(endsHere)) {
      replacements.push([
        worktreeId,
        tabs.map((tab) =>
          endsHere(tab) ? omitStoredFields(tab, ['isPreview', 'serverEntityId']) : tab
        )
      ])
    }
  }
  return replacements.length > 0
    ? replaceTabBuckets(s.unifiedTabsByWorktree ?? {}, replacements)
    : s.unifiedTabsByWorktree
}

export function createOpenFileMutations(
  set: AppStoreSet,
  get: AppStoreGet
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
  // A failed ask is not repeated per keystroke: preview tabs already asked for during a file's current unsaved edit.
  const askedPreviewTabs = new Map<string, Set<string>>()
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
            live.runtimeEnvironmentId !== undefined,
            live.executionHostId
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
    setActiveFile: (fileId, targetWorktreeId, opts) => {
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
      if (opts?.recordFocus !== false) {
        noteUserFilePick(fileId)
      }
      notifyEditorFileChosen(fileId)
      const state = get()
      const worktreeId = targetWorktreeId ?? file.worktreeId ?? state.activeWorktreeId
      if (!worktreeId) {
        return
      }
      clearPendingFrameDrawnFollow(worktreeId)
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
        state.activateTab?.(item.id, { ...opts, worktreeId })
      }
    },

    markFileDirty: (fileId, dirty, opts) => {
      // An edit made after "Don't Save" was never discarded; the new map makes session writers look again.
      if (
        dirty &&
        isEditDroppedOnClose(fileId) &&
        unmarkDroppedEdits(editorBufferSiblingViewIds(get(), fileId))
      ) {
        set((s) => ({ editorDrafts: { ...s.editorDrafts } }))
      }
      let previewKept = false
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
        if (dirty) {
          // A split can preview a file whose shared record is permanent.
          const asked = askedPreviewTabs.get(fileId)
          const previewTabIds = previewTabIdsOf(s, fileId)
          previewKept = file.isPreview === true || previewTabIds.some((id) => !asked?.has(id))
          if (previewKept) {
            askedPreviewTabs.set(fileId, new Set(previewTabIds))
          }
        } else {
          askedPreviewTabs.delete(fileId)
        }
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
        return {
          ...writeEditorBuffer(
            s,
            fileId,
            { isDirty: dirty },
            {
              ...(needsPreviewClear ? { isPreview: undefined } : {}),
              // Saved or discarded: text typed later never came with the move.
              ...(!dirty && file.fromProjectMove ? { fromProjectMove: undefined } : {})
            }
          ),
          // Why every view: views of one record share one draft.
          ...(dropDraft
            ? { editorDrafts: withoutKeys(s.editorDrafts, editorBufferSiblingViewIds(s, fileId)) }
            : {}),
          unifiedTabsByWorktree: keepEditedTabsHere(s, file, dirty)
        }
      })
      // An edit keeps the preview, as a double click: main promotes its tabs, including one its
      // frame has yet to draw (an edit before the frame), once it does.
      if (previewKept) {
        get().makePreviewFilePermanent(fileId)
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
      const target = get().openFiles.find((f) => f.id === fileId)
      set((s) => ({
        openFiles: s.openFiles.map((f) =>
          f.id === fileId
            ? {
                ...f,
                isUntitled: undefined,
                deleteUntouchedOnClose: undefined,
                newlyCreatedUntitled: undefined
              }
            : f
        )
      }))
      // Teach main's layout model that Keep name cleared untitled status.
      if (target?.isUntitled === true) {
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
