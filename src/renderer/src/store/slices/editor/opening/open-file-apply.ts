import { editorOpenTabBarOrder } from '../tabs/workspace-editor-files'
import { toast } from 'sonner'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { captureEditorFileOperationProvenance } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import {
  getRecentlyClosedTabPosition,
  type RecentlyClosedTabPosition
} from '../../tabs/recently-closed-tab-position'
import { pushRecentlyClosedTabKind } from '../../tabs/recently-closed-tabs'
import type { AppState } from '../../../types'
import { closedEditorFileSnapshot } from '../closing/closed-editor-file-snapshot'
import { MAX_RECENT_CLOSED_EDITOR_TABS, type OpenFile } from '../types/open-file'
import {
  findReusableEditorFile,
  getReusableOpenFileModes,
  resolveEditorFileIdForOwner,
  runtimeOwnerKey
} from '../file-ids/editor-file-ids'
import { executionHostKey } from '../file-ids/windows-editor-path-aliases'
import { ownedEditorSshExecutionHostId } from '#shared/workspace-session/workspace-session-pane-ownership'
import {
  buildEditorActiveResult,
  resolveEditorLinkOpenPlacement,
  resolveEditorOpenTargetGroupId
} from '../tabs/editor-open-target-group'
import type { OpenFileOptions } from '../types/editor-files-slice'
import type { EditorOpenLinkIntent } from '../types/editor-open-link-intent'
import { resolveEditorPreviewIntent } from '../tabs/editor-preview-tab-setting'
import {
  findReplaceablePreviewFile,
  getReplaceablePreviewFileId,
  removeEditorStateForReplacedPreview
} from '../tabs/workspace-editor-item'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import { emptySplitGroup, insertSplitGroup } from '../../tabs/tabs-group-actions'
import { translate } from '@/i18n/i18n'
import { hasEditorFrameFlush } from '../buffers/editor-pending-flush'
import { conflictOfOpenedFile } from '../git/git-status-reconciliation'
import { refreshExistingOpenFile } from './open-file-existing-tab-refresh'
import { isLocalEditorFile } from './local-editor-file-alias'

export type OpenFileApplyScratch = {
  editorItemFileId: string
  editorItemRelativePath?: string
  editorItemTargetGroupId: string | undefined
  /** The empty group this open drew for its tab. */
  splitGroupId?: string
  /** Resolved against the setting inside the reducer so the tab can't disagree with its OpenFile. */
  editorItemIsPreview: boolean
  /** For Cmd/Ctrl+Shift+T, once main answered: records the preview it replaced, if it did. */
  recordPreviewMainReplaced?: (s: AppState) => Partial<AppState>
  /** Set when a link's explicit target failed revalidation; state was left untouched. */
  refused: boolean
}

function recentlyClosedPreviewPatch(
  s: AppState,
  placementId: string,
  preview: OpenFile,
  position: RecentlyClosedTabPosition | undefined
): Partial<AppState> {
  const stack = s.recentlyClosedEditorTabsByWorktree[placementId] ?? []
  return {
    recentlyClosedEditorTabsByWorktree: {
      ...s.recentlyClosedEditorTabsByWorktree,
      [placementId]: [
        {
          ...closedEditorFileSnapshot(preview),
          reopenId: preview.id,
          ...(position ? { position } : {})
        },
        ...stack
      ].slice(0, MAX_RECENT_CLOSED_EDITOR_TABS)
    },
    recentlyClosedTabKindsByWorktree: pushRecentlyClosedTabKind(
      s.recentlyClosedTabKindsByWorktree,
      placementId,
      'editor'
    )
  }
}

function resolveOpenFileHostScope(
  file: Omit<OpenFile, 'id' | 'isDirty'>,
  runtimeEnvironmentId: OpenFile['runtimeEnvironmentId'],
  fileWithProvenance: Omit<OpenFile, 'id' | 'isDirty'>,
  explicitExecutionHostId: OpenFileOptions['executionHostId']
): {
  fileWithHost: Omit<OpenFile, 'id' | 'isDirty'>
  ownerExecutionHostId: string | undefined
} {
  if (file.externalSshTargetId?.trim()) {
    return { fileWithHost: file, ownerExecutionHostId: undefined }
  }
  const ownerExecutionHostId = executionHostKey(fileWithProvenance, explicitExecutionHostId)
  const workspaceSshHostId = !runtimeOwnerKey(runtimeEnvironmentId)
    ? ownedEditorSshExecutionHostId(ownerExecutionHostId)
    : undefined
  return {
    fileWithHost: workspaceSshHostId ? { ...file, executionHostId: workspaceSshHostId } : file,
    ownerExecutionHostId
  }
}

export function applyOpenFileToState(
  s: AppState,
  requested: Omit<OpenFile, 'id' | 'isDirty'>,
  options: OpenFileOptions | undefined,
  scratch: OpenFileApplyScratch,
  linkIntent: EditorOpenLinkIntent | null = null,
  alias?: OpenFile
): Partial<AppState> | AppState {
  const { worktreeId } = requested
  const conflict =
    requested.conflict ??
    conflictOfOpenedFile(
      requested,
      s.gitStatusByWorktree[worktreeId]?.find(
        (entry) => entry.conflictStatus && entry.path === requested.relativePath
      )
    )
  const file = conflict ? { ...requested, conflict } : requested
  const placementId = options?.placementWorkspaceId ?? worktreeId
  let operationProvenance = file.operationProvenance
  if (!operationProvenance && file.mode === 'edit' && file.readOnly !== true) {
    try {
      operationProvenance = captureEditorFileOperationProvenance(
        s,
        worktreeId,
        options?.suppressActiveRuntimeFallback ? null : file.runtimeEnvironmentId,
        options?.suppressActiveRuntimeFallback === true || file.runtimeEnvironmentId !== undefined,
        options?.executionHostId
      )
    } catch (error) {
      toast.error(
        extractIpcErrorMessage(
          error,
          translate(
            'components.toastFallbacks.fileOwnerResolveFailed',
            'Failed to resolve file owner.'
          )
        )
      )
      // Why: mirrored tabs can arrive before their graph row; allow convergence while mutation paths still fail closed without provenance.
    }
  }
  const runtimeEnvironmentId = operationProvenance
    ? operationProvenance.generation.route.runtimeEnvironmentId
    : file.runtimeEnvironmentId === null
      ? null
      : (file.runtimeEnvironmentId ??
        (options?.suppressActiveRuntimeFallback
          ? null
          : (s.settings?.activeRuntimeEnvironmentId?.trim() ?? undefined)))
  const reusableOpenFileModes = getReusableOpenFileModes(file.mode)
  const fileWithProvenance = operationProvenance ? { ...file, operationProvenance } : file
  const { fileWithHost, ownerExecutionHostId } = resolveOpenFileHostScope(
    file,
    runtimeEnvironmentId,
    fileWithProvenance,
    options?.executionHostId
  )
  let aliasInState: OpenFile | undefined
  const matched = findReusableEditorFile(
    s,
    fileWithProvenance,
    runtimeEnvironmentId,
    reusableOpenFileModes,
    {
      executionHostId: options?.executionHostId,
      alias,
      onAliasInState: (open) => {
        aliasInState = open
      }
    }
  )
  // Why: same-path diffs (staged vs unstaged, two commits) are separate tabs, so a reopened diff reuses only its own saved id.
  const reopenDiffId = file.mode === 'diff' ? options?.reopenId : undefined
  const existing = reopenDiffId
    ? s.openFiles.find((candidate) => candidate.id === reopenDiffId)
    : (matched ??
      (aliasInState &&
      isLocalEditorFile(s, aliasInState) &&
      isLocalEditorFile(s, { ...file, runtimeEnvironmentId, operationProvenance })
        ? aliasInState
        : undefined))
  // Already-open owner tabs outrank stale reopenId shapes; bare/namespaced drift otherwise points selection at no OpenFile.
  const id = existing
    ? existing.id
    : options?.reopenId && !s.openFiles.some((candidate) => candidate.id === options.reopenId)
      ? options.reopenId
      : resolveEditorFileIdForOwner(
          s,
          file.filePath,
          worktreeId,
          runtimeEnvironmentId,
          reusableOpenFileModes,
          ownerExecutionHostId
        )
  const linkPlacement =
    linkIntent && resolveEditorLinkOpenPlacement(s, worktreeId, linkIntent, id, file.mode)
  if (linkPlacement?.kind === 'refused') {
    scratch.refused = true
    return s
  }
  scratch.editorItemFileId = id
  scratch.editorItemRelativePath =
    existing && existing.filePath !== file.filePath ? existing.relativePath : undefined
  const isPreview = resolveEditorPreviewIntent(s, options?.preview)
  scratch.editorItemIsPreview = isPreview
  const recordReplacedPreview = options?.recordReplacedPreview ?? false
  const splitGroup =
    linkPlacement?.kind === 'split' ? emptySplitGroup(worktreeId, createBrowserUuid()) : undefined
  const splitState =
    splitGroup && linkPlacement?.kind === 'split'
      ? insertSplitGroup(s, worktreeId, linkPlacement.split, splitGroup)
      : undefined
  // Why: resolve the target group up-front so preview replacement is scoped to it (group B open must not evict group A's preview).
  // The split group lives only in splitState until this update lands, so it bypasses the live-group check.
  const targetGroupId =
    splitGroup?.id ??
    resolveEditorOpenTargetGroupId(
      s,
      placementId,
      linkPlacement?.kind === 'group' ? linkPlacement.groupId : options?.targetGroupId
    )
  scratch.editorItemTargetGroupId = targetGroupId
  scratch.splitGroupId = splitGroup?.id
  const activeResult =
    options?.selection === 'none' ? {} : buildEditorActiveResult(s, placementId, id)
  if (existing) {
    const refreshed = refreshExistingOpenFile({
      existing,
      file: {
        ...fileWithHost,
        relativePath: scratch.editorItemRelativePath ?? file.relativePath,
        // Why: a mounted plugin frame still has to hand over its edits; the next status adds the conflict.
        conflict: hasEditorFrameFlush(s, existing.id) ? existing.conflict : file.conflict
      },
      options,
      isPreview,
      runtimeEnvironmentId,
      operationProvenance
    })
    if (!refreshed) {
      return { ...splitState, ...activeResult }
    }
    return {
      ...splitState,
      openFiles: s.openFiles.map((f) => (f.id === id ? refreshed : f)),
      ...activeResult
    }
  }

  // Why: scope preview replacement to worktreeId + targetGroupId so link clicks in group B don't evict group A's previews.
  let newFiles = s.openFiles
  if (isPreview) {
    const replaceablePreviewId = getReplaceablePreviewFileId(s, placementId, targetGroupId)
    const existingPreviewIdx = s.openFiles.findIndex((f) => f.id === replaceablePreviewId)
    if (existingPreviewIdx !== -1) {
      const replacedPreview = s.openFiles[existingPreviewIdx]
      // Why: reuse the shared eviction helper so per-file cursor/draft/visibility cleanup stays in one place.
      const {
        editorDrafts: nextEditorDrafts,
        editorCursorLine: nextEditorCursorLine,
        markdownViewMode: nextMarkdownViewMode,
        markdownRichModeSizeOverride: nextMarkdownRichModeSizeOverride,
        editorViewMode: nextEditorViewMode,
        markdownFrontmatterVisible: nextMarkdownFrontmatterVisible,
        markdownTableOfContentsVisible: nextMarkdownTableOfContentsVisible
      } = removeEditorStateForReplacedPreview(s, replacedPreview, id)
      newFiles = s.openFiles.map((f, i) =>
        i === existingPreviewIdx
          ? {
              ...fileWithHost,
              id,
              isDirty: false,
              isPreview: true,
              runtimeEnvironmentId,
              operationProvenance
            }
          : f
      )
      const prevOrder = s.tabBarOrderByWorktree?.[placementId]
      const previewTabBarUpdate = prevOrder
        ? {
            tabBarOrderByWorktree: {
              ...s.tabBarOrderByWorktree,
              [placementId]: prevOrder.map((eid) => (eid === replacedPreview.id ? id : eid))
            }
          }
        : {}
      // Capture evicted previews for Cmd/Ctrl+Shift+T only when requested; explorer single-clicks stay silent.
      const recentlyClosedUpdate =
        recordReplacedPreview && replacedPreview.id !== id
          ? recentlyClosedPreviewPatch(
              s,
              placementId,
              replacedPreview,
              getRecentlyClosedTabPosition(s, placementId, replacedPreview.id)
            )
          : {}
      return {
        ...splitState,
        openFiles: newFiles,
        editorDrafts: nextEditorDrafts,
        editorCursorLine: nextEditorCursorLine,
        markdownViewMode: nextMarkdownViewMode,
        markdownRichModeSizeOverride: nextMarkdownRichModeSizeOverride,
        editorViewMode: nextEditorViewMode,
        markdownFrontmatterVisible: nextMarkdownFrontmatterVisible,
        markdownTableOfContentsVisible: nextMarkdownTableOfContentsVisible,
        ...recentlyClosedUpdate,
        ...previewTabBarUpdate,
        ...activeResult
      }
    }
    const previewLeftToMain = recordReplacedPreview
      ? findReplaceablePreviewFile(s, placementId, targetGroupId)
      : undefined
    if (previewLeftToMain) {
      const position = getRecentlyClosedTabPosition(s, placementId, previewLeftToMain.id)
      scratch.recordPreviewMainReplaced = (now) =>
        now.openFiles.some((open) => open.id === previewLeftToMain.id)
          ? now
          : recentlyClosedPreviewPatch(now, placementId, previewLeftToMain, position)
    }
  }

  return {
    ...splitState,
    openFiles: [
      ...newFiles,
      {
        ...fileWithHost,
        id,
        isDirty: false,
        isPreview: isPreview || undefined,
        runtimeEnvironmentId,
        operationProvenance
      }
    ],
    ...editorOpenTabBarOrder(s, placementId, id),
    ...activeResult
  }
}
