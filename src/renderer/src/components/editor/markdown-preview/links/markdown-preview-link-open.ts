import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import { relativePathInsideRoot } from '../../../../../../shared/file-access/cross-platform-path'
import {
  isLocalPathOpenBlocked,
  showLocalPathOpenBlockedToast
} from '@/lib/files/os-open/local-path-open-guard'
import { getLinkSourceLocalOpenOwner } from '@/lib/links/ownership/link-source-local-open-owner'
import type { BotChatResultPlacement } from '@/store/bots/bot-chat-document-tabs'
import { afterPendingEntityTabs } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { useAppStore } from '@/store/index'
import { scheduleEditorLineReveal } from '@/store/slices/editor/focus/editor-focus-reveal'
import type { EditorFileOperationProvenance } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import {
  resolveRemoteMarkdownFileLink,
  showRemoteMarkdownFileResolutionError
} from '../../markdown/link-routing/markdown-remote-file-link'
import { findMarkdownPreviewOpenedEditFileId } from './markdown-preview-source-routing'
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
    targetGroupId?: string
  }
): void {
  const { lineTarget, anchor, context, isCurrent, targetGroupId } = options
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
    openFile(
      {
        filePath: target.targetAbsolutePath,
        relativePath: target.targetRelativePath,
        worktreeId: target.targetWorktreeId,
        runtimeEnvironmentId: target.targetRuntimeEnvironmentId,
        language,
        mode: 'edit',
        ...authorityFields
      },
      { targetGroupId }
    )
    const openedState = useAppStore.getState()
    const targetFileId = findMarkdownPreviewOpenedEditFileId(
      openedState.openFiles,
      openedState.activeFileIdByWorktree,
      { filePath: target.targetAbsolutePath, worktreeId: target.targetWorktreeId }
    )
    if (language === 'markdown') {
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
      { anchor, targetGroupId }
    )
    return
  }

  openFile(
    {
      filePath: target.targetAbsolutePath,
      relativePath: target.targetRelativePath,
      worktreeId: target.targetWorktreeId,
      runtimeEnvironmentId: target.targetRuntimeEnvironmentId,
      language,
      mode: 'edit',
      ...authorityFields
    },
    { targetGroupId, ...(targetGroupId ? { preview: true } : {}) }
  )
}

export async function openBotChatResultFile({
  workspaceId,
  sourceOwner,
  absolutePath,
  anchor,
  lineTarget,
  placement
}: {
  workspaceId: string
  sourceOwner: HttpLinkSourceOwner
  absolutePath: string
  anchor: string | null
  lineTarget: { line: number; column?: number } | null
  placement: BotChatResultPlacement
}): Promise<void> {
  const state = useAppStore.getState()
  if (isLocalPathOpenBlocked(getLinkSourceLocalOpenOwner(state, sourceOwner, workspaceId))) {
    showLocalPathOpenBlockedToast()
    return
  }
  const latestLink = beginLinkOpenRequest()
  const isCurrent = () => latestLink() && placement.isCurrent()
  const relativePath = relativePathInsideRoot(placement.homeFolder, absolutePath)
  try {
    const stats = await statRuntimePath(
      {
        target: { kind: 'local' },
        worktreeId: workspaceId,
        worktreePath: placement.homeFolder
      },
      absolutePath,
      relativePath === null ? userNamedFileAccess() : undefined
    )
    if (stats.isDirectory || !isCurrent()) {
      return
    }
  } catch {
    if (isCurrent()) {
      toast.error(
        translate(
          'auto.components.editor.MarkdownPreview.6c043947ae',
          'File not found: {{value0}}',
          {
            value0: relativePath ?? absolutePath
          }
        )
      )
    }
    return
  }
  openResolvedMarkdownPreviewTarget(
    {
      targetAbsolutePath: absolutePath,
      targetRelativePath: relativePath ?? absolutePath,
      targetWorktreeId: workspaceId,
      targetRuntimeEnvironmentId: null,
      ...(relativePath === null ? { readOnly: true } : {})
    },
    { lineTarget, anchor, context: state, isCurrent, targetGroupId: placement.groupId }
  )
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
