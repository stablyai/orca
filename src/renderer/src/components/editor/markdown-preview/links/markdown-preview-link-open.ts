import { afterPendingEntityTabs } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { useAppStore } from '@/store/index'
import { openLinkedHtmlPage } from '@/lib/browser/documents/open-linked-html-page'
import { scheduleEditorLineReveal } from '@/store/slices/editor/focus/editor-focus-reveal'
import type { EditorFileOperationProvenance } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import {
  resolveRemoteMarkdownFileLink,
  showRemoteMarkdownFileResolutionError
} from '@/lib/editor/markdown/link-routing/markdown-remote-file-link'
import { findMarkdownPreviewOpenedEditFileId } from './markdown-preview-source-routing'
import { lineRevealNeedsSourceView } from '@/lib/editor/view-state/markdown-view-modes'
import type { MarkdownPreviewLinkContext } from './markdown-preview-link-actions'

export type PreviewResolvedFileTarget = {
  targetAbsolutePath: string
  targetRelativePath: string
  targetWorktreeId: string
  targetRuntimeEnvironmentId: string | null | undefined
  externalSshTargetId?: string
  terminalArtifactGrantId?: string
  readOnly?: true
  operationProvenance?: EditorFileOperationProvenance
}

export function openResolvedMarkdownPreviewTarget(
  target: PreviewResolvedFileTarget,
  options: {
    lineTarget: { line: number; column?: number } | null
    anchor: string | null
    context: Pick<
      MarkdownPreviewLinkContext,
      'openFile' | 'openMarkdownPreview' | 'setMarkdownViewMode'
    >
    isCurrent?: () => boolean
  }
): void {
  const { lineTarget, anchor, context, isCurrent } = options
  const { openFile, openMarkdownPreview, setMarkdownViewMode } = context
  const language = detectLanguage(target.targetAbsolutePath)
  const authorityFields = {
    ...(target.externalSshTargetId ? { externalSshTargetId: target.externalSshTargetId } : {}),
    ...(target.terminalArtifactGrantId
      ? { terminalArtifactGrantId: target.terminalArtifactGrantId }
      : {}),
    ...(target.readOnly ? { readOnly: target.readOnly } : {}),
    ...(target.operationProvenance ? { operationProvenance: target.operationProvenance } : {})
  }

  if (lineTarget) {
    const opened = openFile(
      {
        filePath: target.targetAbsolutePath,
        relativePath: target.targetRelativePath,
        worktreeId: target.targetWorktreeId,
        runtimeEnvironmentId: target.targetRuntimeEnvironmentId,
        language,
        mode: 'edit',
        ...authorityFields
      },
      { requireSelectionForResult: true }
    )
    const finishReveal = (targetFileId: string | undefined): void => {
      if (!targetFileId || (isCurrent && !isCurrent())) {
        return
      }
      if (lineRevealNeedsSourceView(target.targetAbsolutePath, language)) {
        setMarkdownViewMode(targetFileId, 'source')
      }
      // Why: wait for the tab, then keep its reveal alive after Preview teardown unless a newer click took over.
      afterPendingEntityTabs(target.targetWorktreeId, targetFileId, () => {
        if (isCurrent && !isCurrent()) {
          return
        }
        scheduleEditorLineReveal(
          useAppStore.getState,
          target.targetAbsolutePath,
          lineTarget.line,
          lineTarget.column,
          targetFileId
        )
      })
    }
    if (typeof opened === 'string') {
      const openedState = useAppStore.getState()
      finishReveal(
        opened ||
          findMarkdownPreviewOpenedEditFileId(
            openedState.openFiles,
            openedState.activeFileIdByWorktree,
            { filePath: target.targetAbsolutePath, worktreeId: target.targetWorktreeId }
          )
      )
    } else {
      void opened.then(finishReveal)
    }
    return
  }

  if (language === 'markdown') {
    openMarkdownPreview(
      {
        filePath: target.targetAbsolutePath,
        relativePath: target.targetRelativePath,
        worktreeId: target.targetWorktreeId,
        runtimeEnvironmentId: target.targetRuntimeEnvironmentId,
        language,
        ...authorityFields
      },
      { anchor }
    )
    return
  }

  if (
    !target.terminalArtifactGrantId &&
    !target.externalSshTargetId &&
    openLinkedHtmlPage({
      filePath: target.targetAbsolutePath,
      worktreeId: target.targetWorktreeId,
      runtimeEnvironmentId: target.targetRuntimeEnvironmentId,
      anchor
    })
  ) {
    return
  }

  openFile({
    filePath: target.targetAbsolutePath,
    relativePath: target.targetRelativePath,
    worktreeId: target.targetWorktreeId,
    runtimeEnvironmentId: target.targetRuntimeEnvironmentId,
    language,
    mode: 'edit',
    ...authorityFields
  })
}

export async function openRemoteMarkdownPreviewLink({
  sourceOwner,
  sourceRoutingWorktreeId,
  worktreeRoot,
  absolutePath,
  lineTarget,
  anchor,
  context,
  isCurrent
}: {
  sourceOwner: Extract<HttpLinkSourceOwner, { kind: 'runtime' | 'ssh' }>
  sourceRoutingWorktreeId: string | null
  worktreeRoot: string | null
  absolutePath: string
  lineTarget: { line: number; column?: number } | null
  anchor: string | null
  context: Pick<
    MarkdownPreviewLinkContext,
    'openFile' | 'openMarkdownPreview' | 'setMarkdownViewMode'
  >
  isCurrent: () => boolean
}): Promise<void> {
  const resolution = await resolveRemoteMarkdownFileLink({
    sourceOwner,
    sourceWorktreeId: sourceRoutingWorktreeId,
    worktreeRoot,
    absolutePath,
    getState: useAppStore.getState,
    isCurrent
  })
  if (resolution.kind === 'aborted' || !isCurrent()) {
    return
  }
  if (resolution.kind === 'directory' || resolution.kind === 'error') {
    showRemoteMarkdownFileResolutionError(resolution)
    return
  }
  if (resolution.kind === 'workspace-file') {
    if (resolution.worktreeId !== sourceRoutingWorktreeId) {
      activateAndRevealWorkspace(resolution.worktreeId, {
        providesInitialSurface: true,
        executionHostId: resolution.executionHostId
      })
    }
    openResolvedMarkdownPreviewTarget(
      {
        targetAbsolutePath: resolution.absolutePath,
        targetRelativePath: resolution.relativePath,
        targetWorktreeId: resolution.worktreeId,
        targetRuntimeEnvironmentId: resolution.runtimeEnvironmentId
      },
      { lineTarget, anchor, context, isCurrent }
    )
    return
  }
  openResolvedMarkdownPreviewTarget(
    {
      targetAbsolutePath: resolution.absolutePath,
      targetRelativePath: resolution.relativePath,
      targetWorktreeId: resolution.worktreeId,
      targetRuntimeEnvironmentId: resolution.runtimeEnvironmentId,
      terminalArtifactGrantId: resolution.terminalArtifactGrantId,
      readOnly: resolution.readOnly
    },
    { lineTarget, anchor, context, isCurrent }
  )
}
