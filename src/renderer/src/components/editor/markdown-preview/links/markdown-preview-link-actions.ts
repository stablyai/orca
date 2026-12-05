import { toast } from 'sonner'
import { getConnectionIdForFile } from '@/lib/workspace/ownership/connection-context'
import {
  isLocalPathOpenBlocked,
  showLocalPathOpenBlockedToast
} from '@/lib/files/os-open/local-path-open-guard'
import { getLinkSourceLocalOpenOwner } from '@/lib/links/ownership/link-source-local-open-owner'
import { translate } from '@/i18n/i18n'
import { requireRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { useAppStore } from '@/store/index'
import { relativePathInsideRoot } from '../../../../../../shared/file-access/cross-platform-path'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import {
  assertEditorFileOperationCurrent,
  captureEditorFileOperationProvenance,
  type EditorFileOperationProvenance
} from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { toSshExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { openMarkdownExternalUrl } from '../../markdown/link-routing/markdown-external-url-open'
import { resolveMarkdownLinkTarget } from '../../markdown/link-routing/markdown-internal-links'
import {
  fileUrlToAbsolutePath,
  resolveMarkdownPreviewHref
} from '../../markdown/link-routing/markdown-preview-links'
import { findMarkdownPreviewTargetWorktree } from './markdown-preview-source-routing'
import {
  handleMarkdownPreviewSystemLinkClick,
  markdownPreviewLinkEditorOpener
} from './markdown-preview-system-link-action'
import { openMarkdownFileLinkWithSystemDefault } from '../../markdown/link-routing/markdown-file-link-system-open'
import {
  openRemoteMarkdownPreviewLink,
  openResolvedMarkdownPreviewTarget
} from './markdown-preview-link-open'
import type { MarkdownPreviewFoundation } from '../surface/use-markdown-preview-foundation'
import type { MarkdownPreviewViewport } from '../viewport/use-markdown-preview-viewport'

export type MarkdownPreviewLinkContext = Pick<
  MarkdownPreviewFoundation,
  | 'isMac'
  | 'sourceOwner'
  | 'sourceRoutingWorktreeId'
  | 'resolvedSourceRuntimeEnvironmentId'
  | 'worktreeRoot'
  | 'worktreesByRepo'
  | 'sourceWorktree'
  | 'activateMarkdownLink'
  | 'openFile'
  | 'openMarkdownPreview'
  | 'setMarkdownViewMode'
> &
  Pick<MarkdownPreviewViewport, 'scrollToAnchor'>

export function isMarkdownPreviewExternalHttpHref(
  href: string | undefined,
  filePath: string
): boolean {
  if (!href) {
    return false
  }
  const target = resolveMarkdownPreviewHref(href, filePath)
  return target?.protocol === 'http:' || target?.protocol === 'https:'
}

export function handleMarkdownPreviewLinkAuxClick({
  event,
  href,
  filePath,
  context
}: {
  event: React.MouseEvent
  href: string | undefined
  filePath: string
  context: Pick<MarkdownPreviewLinkContext, 'sourceOwner' | 'sourceRoutingWorktreeId'>
}): void {
  if (event.defaultPrevented || event.button !== 1 || !href) {
    return
  }
  const target = resolveMarkdownPreviewHref(href, filePath)
  if (!target || (target.protocol !== 'http:' && target.protocol !== 'https:')) {
    return
  }
  event.preventDefault()
  openMarkdownExternalUrl(target.toString(), {
    state: useAppStore.getState(),
    worktreeId: context.sourceRoutingWorktreeId,
    sourceOwner: context.sourceOwner,
    destination: 'system'
  })
}

export async function handleMarkdownPreviewLinkClick({
  event,
  href,
  filePath,
  context
}: {
  event: React.MouseEvent
  href: string | undefined
  filePath: string
  context: MarkdownPreviewLinkContext
}): Promise<void> {
  if (!href) {
    return
  }

  event.preventDefault()

  const {
    sourceOwner,
    sourceRoutingWorktreeId,
    resolvedSourceRuntimeEnvironmentId,
    worktreeRoot,
    worktreesByRepo,
    sourceWorktree,
    activateMarkdownLink,
    scrollToAnchor
  } = context

  if (href.startsWith('#')) {
    void scrollToAnchor(href.slice(1))
    return
  }

  if (handleMarkdownPreviewSystemLinkClick({ event, href, filePath, context })) {
    return
  }

  const target = resolveMarkdownPreviewHref(href, filePath)
  if (!target) {
    return
  }

  if (target.protocol === 'http:' || target.protocol === 'https:') {
    openMarkdownExternalUrl(target.toString(), {
      state: useAppStore.getState(),
      worktreeId: sourceRoutingWorktreeId,
      sourceOwner
    })
    return
  }

  if (target.protocol !== 'file:') {
    return
  }

  const classified = resolveMarkdownLinkTarget(href, filePath, worktreeRoot)
  const classifiedFileTarget =
    classified?.kind === 'markdown' || classified?.kind === 'file' ? classified : null
  const absolutePath = classifiedFileTarget?.absolutePath ?? fileUrlToAbsolutePath(target)
  if (!absolutePath) {
    return
  }
  const lineTarget =
    classifiedFileTarget?.line !== undefined
      ? { line: classifiedFileTarget.line, column: classifiedFileTarget.column }
      : null
  const anchor = target.hash ? target.hash.slice(1) : null

  // Why: same-file anchors need no ownership resolution.
  if (absolutePath === filePath && target.hash && !lineTarget) {
    void scrollToAnchor(target.hash.slice(1))
    return
  }

  if (sourceOwner.kind === 'unknown') {
    return
  }

  const isCurrent = beginLinkOpenRequest()
  const targetWorktree = findMarkdownPreviewTargetWorktree(
    worktreesByRepo,
    absolutePath,
    sourceWorktree,
    sourceOwner
  )
  if (!targetWorktree) {
    if (sourceOwner.kind === 'runtime' || sourceOwner.kind === 'ssh') {
      await openRemoteMarkdownPreviewLink({
        sourceOwner,
        sourceRoutingWorktreeId,
        worktreeRoot,
        absolutePath,
        lineTarget,
        anchor,
        context,
        isCurrent
      })
      return
    }
    if (sourceRoutingWorktreeId && worktreeRoot) {
      void activateMarkdownLink(href, {
        sourceFilePath: filePath,
        worktreeId: sourceRoutingWorktreeId,
        worktreeRoot,
        runtimeEnvironmentId: resolvedSourceRuntimeEnvironmentId,
        sourceOwner
      })
      return
    }
    if (
      isLocalPathOpenBlocked(
        getLinkSourceLocalOpenOwner(useAppStore.getState(), sourceOwner, sourceRoutingWorktreeId)
      )
    ) {
      // Why: an unmatched remote path cannot fall back to the client OS.
      showLocalPathOpenBlockedToast()
      return
    }
    void openMarkdownFileLinkWithSystemDefault(
      target.toString(),
      markdownPreviewLinkEditorOpener(href, filePath, context)
    )
    return
  }

  const relativePath = relativePathInsideRoot(targetWorktree.path, absolutePath)
  if (relativePath === null) {
    return
  }
  const targetConnectionId =
    sourceOwner.kind === 'runtime' ? null : getConnectionIdForFile(targetWorktree.id, absolutePath)
  if (targetConnectionId === undefined) {
    return
  }
  let targetSshProvenance: EditorFileOperationProvenance | undefined
  if (targetConnectionId) {
    try {
      targetSshProvenance = captureEditorFileOperationProvenance(
        useAppStore.getState(),
        targetWorktree.id,
        null,
        true,
        toSshExecutionHostId(targetConnectionId)
      )
    } catch {
      return
    }
  }
  try {
    const stats = await statRuntimePath(
      {
        target:
          sourceOwner.kind === 'runtime'
            ? runtimeTargetForOwnerEnvironment(sourceOwner.runtimeEnvironmentId)
            : requireRuntimeTargetForFileOwner(
                useAppStore.getState(),
                targetWorktree.id,
                resolvedSourceRuntimeEnvironmentId
              ),
        worktreeId: targetWorktree.id,
        worktreePath: targetWorktree.path,
        connectionId: targetConnectionId ?? undefined
      },
      absolutePath
    )
    if (!isCurrent()) {
      return
    }
    if (stats.isDirectory) {
      toast.error(
        translate(
          'auto.components.editor.MarkdownPreview.759463a221',
          'Cannot open directory: {{value0}}',
          { value0: relativePath }
        )
      )
      return
    }
  } catch {
    if (!isCurrent()) {
      return
    }
    toast.error(
      translate('auto.components.editor.MarkdownPreview.6c043947ae', 'File not found: {{value0}}', {
        value0: relativePath
      })
    )
    return
  }

  if (targetConnectionId && targetSshProvenance) {
    try {
      assertEditorFileOperationCurrent(
        useAppStore.getState(),
        targetWorktree.id,
        targetSshProvenance
      )
    } catch {
      return
    }
    if (getConnectionIdForFile(targetWorktree.id, absolutePath) !== targetConnectionId) {
      return
    }
  }

  openResolvedMarkdownPreviewTarget(
    {
      targetAbsolutePath: absolutePath,
      targetRelativePath: relativePath,
      targetWorktreeId: targetWorktree.id,
      targetRuntimeEnvironmentId: targetConnectionId ? null : resolvedSourceRuntimeEnvironmentId,
      ...(targetConnectionId
        ? { externalSshTargetId: targetConnectionId, operationProvenance: targetSshProvenance }
        : {})
    },
    { lineTarget, anchor, context }
  )
}
