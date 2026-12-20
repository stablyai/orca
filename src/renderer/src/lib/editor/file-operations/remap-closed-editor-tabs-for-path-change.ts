import { useAppStore } from '@/store/index'
import {
  afterPendingTab,
  isTabClosePending
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { editorPlacementIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import {
  rewriteRecentlyClosedEditorTabs,
  type MovingClosedTab,
  movingClosedTabs
} from '@/store/slices/editor/closing/rewrite-recently-closed-editor-tabs'
import { basename } from '@/lib/path'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import {
  buildDiffEditorFileId,
  resolveMarkdownPreviewTarget
} from '@/store/slices/editor/file-ids/editor-file-ids'
import type { AppState } from '@/store/types'
import type { ClosedEditorTabSnapshot } from '@/store/slices/editor/types/open-file'
import { movedEditorPaths, type EditorPathMove } from './remap-open-editor-tabs-for-path-change'

function linkPreview(state: AppState, moved: ClosedEditorTabSnapshot): ClosedEditorTabSnapshot {
  const { id, sourceFileId } = resolveMarkdownPreviewTarget(
    state,
    moved,
    moved.runtimeEnvironmentId
  )
  return { ...moved, reopenId: id, markdownPreviewSourceFileId: sourceFileId }
}

function movedTab(
  state: AppState | null,
  file: ClosedEditorTabSnapshot,
  paths: ReturnType<typeof movedEditorPaths>
): ClosedEditorTabSnapshot {
  const filePath = paths.updatedPathOf(file)
  const relativePath = paths.relativeOf(file, filePath)
  const moved = { ...file, filePath, relativePath, language: detectLanguage(basename(filePath)) }
  if (file.mode === 'diff') {
    return {
      ...moved,
      reopenId: buildDiffEditorFileId(
        file.worktreeId,
        'unstaged',
        relativePath,
        file.runtimeEnvironmentId
      )
    }
  }
  if (file.mode === 'markdown-preview') {
    return state ? linkPreview(state, moved) : moved
  }
  return {
    ...moved,
    reopenId: undefined,
    ...(file.isUntitled && file.filePath === paths.fromPath
      ? { isUntitled: undefined, deleteUntouchedOnClose: undefined }
      : {})
  }
}

type TabMove = {
  previous: ClosedEditorTabSnapshot
  moved: ClosedEditorTabSnapshot
  entry: MovingClosedTab
}

// The close request may predate the disk rename and reach history after the layout reply.
function followPendingClose(move: EditorPathMove, id: string): void {
  useAppStore.setState((state) => {
    const paths = movedEditorPaths(state, move)
    return rewriteRecentlyClosedEditorTabs(state, (file) =>
      file.reopenId === id && paths.followsMove(file) ? movedTab(state, file, paths) : file
    )
  })
}

export function prepareClosedEditorMove(
  move: EditorPathMove,
  before: AppState,
  affected: readonly { id: string }[]
): (committed: boolean) => void {
  const history = before.recentlyClosedEditorTabsByWorktree
  const paths = movedEditorPaths(before, move)
  const changes = new Map<ClosedEditorTabSnapshot, TabMove>()
  // A child rename can finish before its parent's layout reply. Follow disk order for both.
  function stage(file: ClosedEditorTabSnapshot): void {
    const pending = movingClosedTabs.get(file)
    const previous = pending?.file ?? file
    if (!paths.followsMove(previous) || changes.has(file)) {
      return
    }
    const moved = movedTab(null, previous, paths)
    const entry = pending ?? { file, pending: 0 }
    changes.set(file, { previous, moved, entry })
    entry.file = moved
    entry.pending++
    movingClosedTabs.set(file, entry)
  }
  // A pending reopen may have been evicted by later closes.
  for (const [file, pending] of movingClosedTabs) {
    if (pending.open) {
      stage(file)
    }
  }
  for (const stack of Object.values(history)) {
    stack.forEach(stage)
  }
  return (committed) => {
    const state = useAppStore.getState()
    const reverse = committed
      ? null
      : movedEditorPaths(state, { ...move, fromPath: move.toPath, toPath: move.fromPath })
    for (const [file, { previous, moved, entry }] of changes) {
      if (reverse && reverse.followsMove(entry.file)) {
        entry.file = entry.file === moved ? previous : movedTab(state, entry.file, reverse)
      }
      if (--entry.pending === 0) {
        // Only the accepted layout knows which same-path editor got the owner-qualified ID.
        if (entry.file.mode === 'markdown-preview') {
          entry.file = linkPreview(state, entry.file)
        }
        movingClosedTabs.delete(file)
      } else {
        changes.delete(file)
      }
    }
    const affectedIds = new Set(affected.map((file) => file.id))
    const prior = committed ? null : new Set(Object.values(history).flat())
    useAppStore.setState((current) =>
      rewriteRecentlyClosedEditorTabs(current, (file) => {
        const finished = changes.get(file)
        if (finished) {
          return finished.entry.file
        }
        if (movingClosedTabs.has(file)) {
          return file
        }
        // A rollback moves new closes back with the folder, leaving older destination records alone.
        if (reverse) {
          return !prior?.has(file) && reverse.followsMove(file)
            ? movedTab(current, file, reverse)
            : file
        }
        return file.reopenId && affectedIds.has(file.reopenId) && paths.followsMove(file)
          ? movedTab(current, file, paths)
          : file
      })
    )
    if (committed && affectedIds.size) {
      const placements = editorPlacementIndex(before.unifiedTabsByWorktree)
      for (const id of affectedIds) {
        for (const tabId of placements.tabIdsByEntityId.get(id) ?? []) {
          if (isTabClosePending(tabId)) {
            afterPendingTab(tabId, () => queueMicrotask(() => followPendingClose(move, id)))
          }
        }
      }
    }
    for (const { entry } of changes.values()) {
      entry.open?.()
    }
  }
}
