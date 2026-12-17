import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { lineRevealNeedsSourceView } from '@/components/editor/view-mode/markdown-preview-controls'
import { useAppStore } from '@/store/index'
import { scheduleEditorLineReveal } from '@/store/slices/editor/focus/editor-focus-reveal'
import '@/store/slices/editor/tabs/editor-open-target-group'
import { isLiveLinkOpenGroup as isLiveEditorOpenGroup } from '@/lib/links/placement/link-open-intent'
import { flashRevealedEditorView } from '@/components/tab-group/editor-reveal/editor-reveal-flash'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type {
  EditorOpenLinkIntent,
  EditorOpenResult
} from '@/store/slices/editor/types/editor-open-link-intent'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { TerminalFileOpenDeps } from './terminal-file-open-deps'
import { diffEditorFileId } from '../../../../../../shared/workspace-session/workspace-session-pane-ownership'

/** An explicit group request may only end in an editor in the scope it was captured from. */
export function isExplicitEditorScopeKept(
  intent: EditorOpenLinkIntent | null,
  worktreeId: string,
  executionHostId: ExecutionHostId,
  clientLocal: boolean
): boolean {
  if (!intent?.targetGroupId || intent.workspaceId !== worktreeId || clientLocal) {
    return false
  }
  return (
    (intent.hostId === null || executionHostId === intent.hostId) &&
    isLiveEditorOpenGroup(useAppStore.getState(), worktreeId, intent.targetGroupId)
  )
}

/** The returned view still exists where the open put it, showing the same document. */
function isOpenedEditorViewCurrent(worktreeId: string, opened: EditorOpenResult): boolean {
  return (useAppStore.getState().unifiedTabsByWorktree?.[worktreeId] ?? []).some(
    (tab) =>
      tab.id === opened.viewStateId &&
      tab.groupId === opened.groupId &&
      tab.entityId === opened.fileId
  )
}

/** Opens a resolved link target beside its source, then reveals its line in exactly that view. */
export function openLinkedFileInEditor(
  file: Omit<OpenFile, 'id' | 'isDirty' | 'language' | 'mode'>,
  intent: EditorOpenLinkIntent | null,
  position: { line: number | null; column: number | null },
  isCurrentRequest: () => boolean,
  diffView?: TerminalFileOpenDeps['diffView']
) {
  const language = detectLanguage(file.filePath)
  const existingViews = useAppStore.getState().unifiedTabsByWorktree?.[file.worktreeId] ?? []
  // Why on shown: a layout-owner build draws a new view only with main's frame.
  const reveal = (shown: EditorOpenResult | null): void => {
    if (!shown) {
      return
    }
    // Why: a link to an already-active tab otherwise changes nothing on screen.
    if (
      isCurrentRequest() &&
      existingViews.some((tab) => tab.id === shown.viewStateId && tab.entityId === shown.fileId)
    ) {
      flashRevealedEditorView(shown.viewStateId)
    }
    if (position.line === null || !isCurrentRequest()) {
      return
    }
    if (lineRevealNeedsSourceView(file.filePath, language)) {
      useAppStore.getState().setMarkdownViewMode(shown.fileId, 'source')
    }
    // Reveal only in this view; other document views keep their cursors, and later clicks supersede this request.
    scheduleEditorLineReveal(
      useAppStore.getState,
      file.filePath,
      position.line,
      position.column ?? 1,
      shown.fileId,
      {
        viewStateId: shown.viewStateId,
        canApply: () => isCurrentRequest() && isOpenedEditorViewCurrent(file.worktreeId, shown)
      }
    )
  }
  const turnDiff =
    diffView?.diffSource === 'turn'
      ? diffEditorFileId(file.worktreeId, 'turn', file.relativePath, file.runtimeEnvironmentId)
      : undefined
  return useAppStore.getState().openFileForLink(
    {
      ...file,
      language,
      ...(diffView ? { mode: 'diff', readOnly: true, ...diffView } : { mode: 'edit' })
    },
    // Why: a turn's diff keeps a tab of its own instead of taking over another diff of the file.
    { forceContentReload: true, ...(turnDiff ? { reopenId: turnDiff } : {}) },
    intent,
    reveal,
    isCurrentRequest
  )
}
