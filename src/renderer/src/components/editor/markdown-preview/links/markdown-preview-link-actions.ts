import { toast } from 'sonner'
import { getConnectionIdForFile } from '@/lib/workspace/ownership/connection-context'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import {
  currentWindowKey,
  ownerWindowKeyOfWorkspace
} from '@/lib/workspace/ownership/window-ownership-client'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  isLocalPathOpenBlocked,
  showLocalPathOpenBlockedToast
} from '@/lib/files/os-open/local-path-open-guard'
import { getLinkSourceLocalOpenOwner } from '@/lib/browser/navigation/link-source-local-open-owner'
import { translate } from '@/i18n/i18n'
import { requireRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { relativePathInsideRoot } from '../../../../../../shared/file-access/cross-platform-path'
import { beginLinkOpenRequest, takeLinkOpenOrder } from '@/lib/links/link-open-request'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { onWorkspaceActivation } from '@/lib/workspace/activation/workspace-activation-signal'
import { findLocalLinkOwnerWorktree } from '@/store/slices/editor/markdown/markdown-link-owner-worktree'
import { openMarkdownExternalUrl } from '@/lib/editor/markdown/markdown-external-url-open'
import { handleMailtoLinkClick } from '@/lib/editor/markdown/markdown-mailto-link'
import {
  absolutePathToFileUri,
  resolveMarkdownLinkTarget
} from '@/lib/editor/markdown/markdown-internal-links'
import {
  isMarkdownPreviewSystemBrowserModifier,
  resolveMarkdownPreviewHref
} from '../../markdown/link-routing/markdown-preview-links'
import { findMarkdownPreviewTargetWorktree } from './markdown-preview-source-routing'
import {
  handleMarkdownPreviewSystemLinkClick,
  markdownPreviewLinkEditorOpener
} from './markdown-preview-system-link-action'
import { openMarkdownFileLinkWithSystemDefault } from '../../markdown/link-routing/markdown-file-link-system-open'
import { preferRepositoryRootHref } from '@/lib/editor/markdown/link-routing/markdown-repository-root-link'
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
  href: rawHref,
  filePath,
  context
}: {
  event: React.MouseEvent
  href: string | undefined
  filePath: string
  context: MarkdownPreviewLinkContext
}): Promise<void> {
  if (!rawHref || handleMailtoLinkClick(event, rawHref)) {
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

  if (rawHref.startsWith('#')) {
    void scrollToAnchor(rawHref.slice(1))
    return
  }

  // Why: taken before the lookup, so a slow host cannot put this click ahead of a newer one.
  const clickOrder = takeLinkOpenOrder()
  let request: (() => boolean) | undefined
  const beginFileOpen = (): (() => boolean) => {
    request ??= beginLinkOpenRequest(clickOrder)
    return request
  }
  const activeAtClick = useAppStore.getState().activeWorktreeId
  const source = { ...context, sourceFilePath: filePath, worktreeId: sourceRoutingWorktreeId }
  const href = await preferRepositoryRootHref(
    rawHref,
    source,
    useAppStore.getState,
    (candidate) => {
      // A same-page heading scrolls without superseding a file open.
      if (
        candidate.absolutePath !== filePath ||
        candidate.line !== undefined ||
        isMarkdownPreviewSystemBrowserModifier(event, context.isMac) ||
        !resolveMarkdownPreviewHref(rawHref, filePath)?.hash
      ) {
        beginFileOpen()
      }
    }
  )

  if (handleMarkdownPreviewSystemLinkClick({ event, href, filePath, context, beginFileOpen })) {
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

  const classified = resolveMarkdownLinkTarget(href, filePath, worktreeRoot)
  if (!classified || (classified.kind !== 'markdown' && classified.kind !== 'file')) {
    return
  }
  const absolutePath = classified.absolutePath
  const lineTarget =
    classified.line !== undefined ? { line: classified.line, column: classified.column } : null
  const anchor = target.hash ? target.hash.slice(1) : null

  // Why: same-file anchors need no ownership resolution.
  if (absolutePath === filePath && target.hash && !lineTarget) {
    void scrollToAnchor(target.hash.slice(1))
    return
  }

  if (sourceOwner.kind === 'unknown') {
    return
  }

  const isCurrent = beginFileOpen()
  if (!isCurrent()) {
    return
  }
  const targetWorktree =
    sourceOwner.kind === 'ssh'
      ? null
      : findMarkdownPreviewTargetWorktree(
          worktreesByRepo,
          absolutePath,
          sourceWorktree,
          sourceOwner
        )
  if (sourceOwner.kind === 'ssh' || (sourceOwner.kind === 'runtime' && !targetWorktree)) {
    // Why: desktop fs:stat rejects direct ssh connectionId; route SSH links through their served runtime channel.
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
  if (!targetWorktree) {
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
      classified.kind === 'file' ? classified.uri : absolutePathToFileUri(absolutePath),
      markdownPreviewLinkEditorOpener(href, filePath, context, isCurrent)
    )
    return
  }

  const relativePath = relativePathInsideRoot(targetWorktree.path, absolutePath)
  if (relativePath === null) {
    return
  }
  const targetConnectionId =
    sourceOwner.kind === 'runtime' ? null : getConnectionIdForFile(targetWorktree.id, absolutePath)
  if (targetConnectionId !== null) {
    return
  }
  // Why: not every switch signals, and comparing only afterwards misses a round trip.
  let wentElsewhere = useAppStore.getState().activeWorktreeId !== activeAtClick
  const stopWatching = onWorkspaceActivation(() => {
    wentElsewhere = true
  })
  const stopWatchingSelection = subscribeAppStoreKeys(['activeWorktreeId'], () => {
    wentElsewhere ||= useAppStore.getState().activeWorktreeId !== activeAtClick
  })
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
        worktreePath: targetWorktree.path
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
  } finally {
    stopWatching()
    stopWatchingSelection()
  }

  // Like a local editor link, keep the absolute file beside its source when another window owns the checkout.
  const placeInSource =
    sourceOwner.kind === 'local' &&
    sourceRoutingWorktreeId &&
    sourceRoutingWorktreeId !== targetWorktree.id &&
    getResolvedExecutionHostIdForWorktree(useAppStore.getState(), targetWorktree.id) ===
      LOCAL_EXECUTION_HOST_ID &&
    ownerWindowKeyOfWorkspace(targetWorktree.id, LOCAL_EXECUTION_HOST_ID) !== currentWindowKey()
  // Why: a tab added off screen is invisible, but a slow stat must not undo a later workspace switch.
  if (
    !placeInSource &&
    sourceRoutingWorktreeId &&
    targetWorktree.id !== sourceRoutingWorktreeId &&
    !wentElsewhere &&
    findLocalLinkOwnerWorktree(useAppStore.getState(), absolutePath, sourceRoutingWorktreeId)
  ) {
    activateAndRevealWorkspace(targetWorktree.id, { providesInitialSurface: true })
  }
  openResolvedMarkdownPreviewTarget(
    {
      targetAbsolutePath: absolutePath,
      targetRelativePath: placeInSource ? absolutePath : relativePath,
      targetWorktreeId: placeInSource ? sourceRoutingWorktreeId : targetWorktree.id,
      targetRuntimeEnvironmentId: resolvedSourceRuntimeEnvironmentId
    },
    { lineTarget, anchor, context, isCurrent }
  )
}
