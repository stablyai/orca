import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import type { MarkdownLinkTarget } from '@/lib/editor/markdown/markdown-internal-links'
import { lineRevealNeedsSourceView } from '@/lib/editor/view-state/markdown-view-modes'
import {
  isLocalPathOpenBlocked,
  showLocalPathOpenBlockedToast
} from '@/lib/files/os-open/local-path-open-guard'
import { getLinkSourceLocalOpenOwner } from '@/lib/browser/navigation/link-source-local-open-owner'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { isHtmlFilePath } from '#shared/file-links/html-file-url'
import type { AppState, AppStoreGet } from '@/store/types'
import { scheduleEditorLineReveal } from '../focus/editor-focus-reveal'
import type { MarkdownLinkContext, MarkdownLinkSource } from './markdown-link-source'

export type MarkdownFileLinkClick = {
  get: AppStoreGet
  ctx: MarkdownLinkContext
  source: MarkdownLinkSource
  target: Extract<MarkdownLinkTarget, { kind: 'markdown' | 'file' }>
  /** False once a newer link click has taken over. */
  isCurrent: () => boolean
}

type LinkedFile = {
  filePath: string
  relativePath: string
  worktreeId: string
  runtimeEnvironmentId: string | null | undefined
  terminalArtifactGrantId?: string
  readOnly?: true
}

async function openLinkedFile(
  { get, target, isCurrent }: MarkdownFileLinkClick,
  file: LinkedFile
): Promise<void> {
  const { line, column, anchor } = target
  // A line target needs the source; a granted file is outside every workspace.
  if (line === undefined && !file.terminalArtifactGrantId && isHtmlFilePath(file.filePath)) {
    // Why dynamic import: store slices must not statically import store-consuming modules.
    const { openLinkedHtmlPage } = await import('@/lib/browser/documents/open-linked-html-page')
    if (!isCurrent() || openLinkedHtmlPage({ ...file, anchor })) {
      return
    }
  }
  const language = detectLanguage(file.filePath)
  const opened = get().openFile(
    {
      filePath: file.filePath,
      relativePath: file.relativePath,
      worktreeId: file.worktreeId,
      runtimeEnvironmentId: file.runtimeEnvironmentId,
      language,
      mode: 'edit',
      ...(file.terminalArtifactGrantId
        ? { terminalArtifactGrantId: file.terminalArtifactGrantId }
        : {}),
      ...(file.readOnly ? { readOnly: file.readOnly } : {})
    },
    {
      preview: true,
      targetGroupId: get().activeGroupIdByWorktree?.[file.worktreeId],
      recordReplacedPreview: true,
      requireSelectionForResult: line !== undefined || (Boolean(anchor) && language === 'markdown')
    }
  )
  const finishNavigation = (fileId: string | undefined): void => {
    if (!fileId || !isCurrent()) {
      return
    }
    // openFile already cleared any earlier anchor; the markdown surface drops it in source mode.
    if (anchor && line === undefined && language === 'markdown') {
      get().setPendingMarkdownAnchor({ fileId, anchor })
    }
    if (line !== undefined) {
      // Why: MonacoEditor drops the reveal if the file stays in rich mode; switch to source using the resolved owner-qualified id.
      if (lineRevealNeedsSourceView(file.filePath, language)) {
        get().setMarkdownViewMode(fileId, 'source')
      }
      scheduleEditorLineReveal(get, file.filePath, line, column, fileId)
    }
  }
  if (typeof opened === 'string') {
    finishNavigation(opened)
  } else {
    void opened.then(finishNavigation)
  }
}

/** Toasts and resolves false when the target is missing or a directory. */
async function canOpenLinkTarget(
  { ctx, source, target, isCurrent }: MarkdownFileLinkClick,
  displayPath: string
): Promise<boolean> {
  try {
    const stats = await statRuntimePath(
      {
        target: runtimeTargetForOwnerEnvironment(source.runtimeEnvironmentId?.trim() || null),
        worktreeId: ctx.worktreeId,
        worktreePath: ctx.worktreeRoot,
        connectionId: source.owner.kind === 'ssh' ? source.owner.connectionId : undefined
      },
      target.absolutePath
    )
    if (!isCurrent()) {
      return false
    }
    if (stats.isDirectory) {
      toast.error(
        translate('auto.store.slices.editor.51f15c37d3', 'Cannot open directory: {{value0}}', {
          value0: displayPath
        })
      )
      return false
    }
    return true
  } catch {
    if (isCurrent()) {
      toast.error(
        translate('auto.store.slices.editor.f2e00db373', 'File not found: {{value0}}', {
          value0: displayPath
        })
      )
    }
    return false
  }
}

export async function openWorktreeFileLink(click: MarkdownFileLinkClick): Promise<void> {
  const { ctx, source, target } = click
  const displayPath = target.relativePath ?? target.absolutePath
  if (!(await canOpenLinkTarget(click, displayPath))) {
    return
  }
  await openLinkedFile(click, {
    filePath: target.absolutePath,
    relativePath: displayPath,
    worktreeId: ctx.worktreeId,
    runtimeEnvironmentId: source.runtimeEnvironmentId
  })
}

/** Resolves the path on the source's own host, which may place it in another workspace. */
export async function openRemoteHostFileLink(
  click: MarkdownFileLinkClick,
  sourceOwner: Extract<HttpLinkSourceOwner, { kind: 'runtime' | 'ssh' }>
): Promise<void> {
  const { get, ctx, target, isCurrent } = click
  // Why dynamic import: store slices must not statically import store-consuming modules (breaks store init cycle).
  const [
    { resolveRemoteMarkdownFileLink, showRemoteMarkdownFileResolutionError },
    { activateAndRevealWorkspace }
  ] = await Promise.all([
    import('@/lib/editor/markdown/link-routing/markdown-remote-file-link'),
    import('@/lib/workspace/activation/worktree-activation')
  ])
  if (!isCurrent()) {
    return
  }
  const resolution = await resolveRemoteMarkdownFileLink({
    sourceOwner,
    sourceWorktreeId: ctx.worktreeId,
    worktreeRoot: ctx.worktreeRoot,
    absolutePath: target.absolutePath,
    getState: get,
    isCurrent
  })
  if (resolution.kind === 'aborted' || !isCurrent()) {
    return
  }
  if (resolution.kind === 'directory' || resolution.kind === 'error') {
    showRemoteMarkdownFileResolutionError(resolution)
    return
  }
  if (resolution.kind === 'workspace-file' && resolution.worktreeId !== ctx.worktreeId) {
    activateAndRevealWorkspace(resolution.worktreeId, {
      providesInitialSurface: true,
      executionHostId: resolution.executionHostId
    })
  }
  await openLinkedFile(click, {
    filePath: resolution.absolutePath,
    relativePath: resolution.relativePath,
    worktreeId: resolution.worktreeId,
    runtimeEnvironmentId: resolution.runtimeEnvironmentId,
    ...(resolution.kind === 'granted-file'
      ? {
          terminalArtifactGrantId: resolution.terminalArtifactGrantId,
          readOnly: resolution.readOnly
        }
      : {})
  })
}

/** Opens a local file outside the source's worktree, in the workspace that owns it if one does. */
export async function openOutsideFileLink(
  click: MarkdownFileLinkClick,
  stateAtClick: AppState
): Promise<void> {
  const { get, ctx, source, target, isCurrent } = click
  if (
    isLocalPathOpenBlocked(getLinkSourceLocalOpenOwner(stateAtClick, source.owner, ctx.worktreeId))
  ) {
    // Outside-worktree file:// is client-local; never interpret remote runtime/SSH paths as desktop files.
    showLocalPathOpenBlockedToast()
    return
  }
  const [{ findLocalLinkOwnerWorktree }, { activateAndRevealWorkspace }] = await Promise.all([
    import('./markdown-link-owner-worktree'),
    import('@/lib/workspace/activation/worktree-activation')
  ])
  if (!isCurrent()) {
    return
  }
  const owner = findLocalLinkOwnerWorktree(get(), target.absolutePath, ctx.worktreeId)
  // Why: a broken link must not switch worktrees before reporting that it cannot open.
  if (owner && !(await canOpenLinkTarget(click, owner.relativePath))) {
    return
  }
  const ownerActivated =
    owner !== null && activateAndRevealWorkspace(owner.worktreeId, { providesInitialSurface: true })
  await openLinkedFile(click, {
    filePath: target.absolutePath,
    relativePath: ownerActivated ? owner.relativePath : target.absolutePath,
    worktreeId: ownerActivated ? owner.worktreeId : ctx.worktreeId,
    runtimeEnvironmentId: source.runtimeEnvironmentId
  })
}
