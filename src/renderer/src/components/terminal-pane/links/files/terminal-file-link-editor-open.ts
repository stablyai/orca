import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { useAppStore } from '@/store/index'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import {
  isWorktreeCreationGenerationCurrent,
  rebaseWorktreeCreationGenerationAfterActivation
} from '@/lib/workspace/creation/worktree-creation-ownership-generation'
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
  canSelectOnSettle?: () => boolean
): EditorOpenResult | null {
  const language = detectLanguage(file.filePath)
  const existingViews = useAppStore.getState().unifiedTabsByWorktree?.[file.worktreeId] ?? []
  const isRevealCurrent = (): boolean => isCurrentRequest() && (canSelectOnSettle?.() ?? true)
  // Why on shown: a layout-owner build draws a new view only with main's frame.
  const reveal = (shown: EditorOpenResult | null): void => {
    if (!shown || !isRevealCurrent()) {
      return
    }
    // Why: a link to an already-active tab otherwise changes nothing on screen.
    if (
      existingViews.some((tab) => tab.id === shown.viewStateId && tab.entityId === shown.fileId)
    ) {
      flashRevealedEditorView(shown.viewStateId)
    }
    if (position.line === null) {
      return
    }
    if (language === 'markdown') {
      // Why: rich Markdown has no line-based reveal consumer; line links must mount Monaco.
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
        canApply: () => isRevealCurrent() && isOpenedEditorViewCurrent(file.worktreeId, shown)
      }
    )
  }
  return useAppStore
    .getState()
    .openFileForLink(
      { ...file, language, mode: 'edit' },
      { forceContentReload: true },
      intent,
      reveal,
      canSelectOnSettle
    )
}

/** Guards creation staleness before refusal toast, workspace activation, and editor open. */
export function activateAndOpenLinkedFileInEditor(args: {
  file: Omit<OpenFile, 'id' | 'isDirty' | 'language' | 'mode'>
  targetWorktreeId: string
  targetExecutionHostId: ExecutionHostId
  clientLocal: boolean
  explicitGroupRequest: boolean
  linkIntent: EditorOpenLinkIntent | null
  position: { line: number | null; column: number | null }
  capturedCreationGeneration: number | undefined
  isCurrentRequest: () => boolean
  refuseExplicitNonEditorRoute: () => boolean
}): void {
  const { capturedCreationGeneration, isCurrentRequest, targetWorktreeId } = args
  const isCreationCurrent = (gen: number | undefined): boolean =>
    gen === undefined || isWorktreeCreationGenerationCurrent(gen)
  if (!isCurrentRequest() || !isCreationCurrent(capturedCreationGeneration)) {
    return
  }
  if (
    args.explicitGroupRequest &&
    !isExplicitEditorScopeKept(
      args.linkIntent,
      targetWorktreeId,
      args.targetExecutionHostId,
      args.clientLocal
    )
  ) {
    // Why: refuse before activating the destination or touching editor state.
    args.refuseExplicitNonEditorRoute()
    return
  }
  let settlementGeneration = capturedCreationGeneration
  if (targetWorktreeId) {
    activateAndRevealWorkspace(targetWorktreeId, {
      providesInitialSurface: true,
      executionHostId: args.targetExecutionHostId
    })
    if (capturedCreationGeneration !== undefined) {
      const rebased = rebaseWorktreeCreationGenerationAfterActivation(
        capturedCreationGeneration,
        targetWorktreeId,
        isCurrentRequest
      )
      if (rebased === null) {
        return
      }
      settlementGeneration = rebased
    }
  }
  if (!isCurrentRequest() || !isCreationCurrent(settlementGeneration)) {
    return
  }
  const canSelectOnSettle =
    settlementGeneration !== undefined
      ? () => isWorktreeCreationGenerationCurrent(settlementGeneration)
      : undefined
  const opened = openLinkedFileInEditor(
    args.file,
    args.linkIntent,
    args.position,
    isCurrentRequest,
    canSelectOnSettle
  )
  if (opened === null) {
    args.refuseExplicitNonEditorRoute()
  }
}
