import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  isLocalPathOpenBlocked,
  showLocalPathOpenBlockedToast
} from '@/lib/files/os-open/local-path-open-guard'
import { getLinkSourceLocalOpenOwner } from '@/lib/browser/navigation/link-source-local-open-owner'
import { useAppStore } from '@/store/index'
import { openMarkdownExternalUrl } from '@/lib/editor/markdown/markdown-external-url-open'
import {
  absolutePathToFileUri,
  resolveMarkdownLinkTarget
} from '@/lib/editor/markdown/markdown-internal-links'
import { openMarkdownFileLinkWithSystemDefault } from '../../markdown/link-routing/markdown-file-link-system-open'
import { openRemoteMarkdownFileWithSystemDefault } from '../../markdown/link-routing/markdown-remote-file-system-open'
import {
  getMarkdownPreviewLinkTarget,
  isMarkdownPreviewSystemBrowserModifier
} from '../../markdown/link-routing/markdown-preview-links'
import type { MarkdownPreviewLinkContext } from './markdown-preview-link-actions'

export function handleMarkdownPreviewSystemLinkClick({
  event,
  href,
  filePath,
  context,
  beginFileOpen
}: {
  event: React.MouseEvent
  href: string
  filePath: string
  context: MarkdownPreviewLinkContext
  beginFileOpen: () => () => boolean
}): boolean {
  const { isMac, sourceOwner, sourceRoutingWorktreeId, worktreeRoot } = context
  if (!isMarkdownPreviewSystemBrowserModifier(event, isMac)) {
    return false
  }
  if (sourceOwner.kind === 'unknown') {
    return true
  }
  const osTarget = getMarkdownPreviewLinkTarget(href, filePath)
  if (!osTarget) {
    return true
  }
  let parsed: URL
  try {
    parsed = new URL(osTarget)
  } catch {
    return true
  }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    openMarkdownExternalUrl(parsed.toString(), {
      state: useAppStore.getState(),
      worktreeId: sourceRoutingWorktreeId,
      sourceOwner,
      modifierHeld: true
    })
    return true
  }
  if (parsed.protocol !== 'file:') {
    return true
  }
  const classified = resolveMarkdownLinkTarget(href, filePath, worktreeRoot)
  if (!classified || (classified.kind !== 'markdown' && classified.kind !== 'file')) {
    return true
  }
  const isCurrent = beginFileOpen()
  if (!isCurrent()) {
    return true
  }
  const openInEditor = markdownPreviewLinkEditorOpener(href, filePath, context, isCurrent)
  if (sourceOwner.kind === 'runtime' || sourceOwner.kind === 'ssh') {
    const absolutePath = classified.absolutePath
    void openRemoteMarkdownFileWithSystemDefault({
      sourceOwner,
      sourceWorktreeId: sourceRoutingWorktreeId,
      worktreeRoot,
      absolutePath,
      openInEditor,
      getState: useAppStore.getState,
      isCurrent
    })
    return true
  }
  if (
    isLocalPathOpenBlocked(
      getLinkSourceLocalOpenOwner(useAppStore.getState(), sourceOwner, sourceRoutingWorktreeId)
    )
  ) {
    // Why: the client OS cannot open server-local runtime or SSH paths.
    showLocalPathOpenBlockedToast()
    return true
  }
  if (classified.kind === 'markdown' || classified.line !== undefined) {
    const cleanUri = absolutePathToFileUri(classified.absolutePath)
    // A click is a user act: it may start the link's stopped WSL distro.
    void window.api.shell
      .pathExists(classified.absolutePath, { wakeWslDistro: true })
      .then((exists) => {
        if (!isCurrent()) {
          return
        }
        if (!exists) {
          toast.error(
            translate(
              'auto.components.editor.MarkdownPreview.6c043947ae',
              'File not found: {{value0}}',
              { value0: classified.relativePath ?? classified.absolutePath }
            )
          )
          return
        }
        void openMarkdownFileLinkWithSystemDefault(cleanUri, openInEditor)
      })
    return true
  }
  // Why: classified.uri escapes a bare % that main's file URL decoder would reject.
  void openMarkdownFileLinkWithSystemDefault(classified.uri, openInEditor)
  return true
}

/** Opens the link in an Orca editor tab when main declines to launch it; null without a workspace. */
export function markdownPreviewLinkEditorOpener(
  href: string,
  filePath: string,
  context: Pick<
    MarkdownPreviewLinkContext,
    | 'sourceRoutingWorktreeId'
    | 'worktreeRoot'
    | 'sourceOwner'
    | 'resolvedSourceRuntimeEnvironmentId'
    | 'activateMarkdownLink'
  >,
  isCurrent: () => boolean
): (() => void) | null {
  const { sourceRoutingWorktreeId, worktreeRoot, sourceOwner } = context
  if (!sourceRoutingWorktreeId) {
    return null
  }
  return () => {
    if (!isCurrent()) {
      return
    }
    void context.activateMarkdownLink(href, {
      sourceFilePath: filePath,
      worktreeId: sourceRoutingWorktreeId,
      worktreeRoot,
      runtimeEnvironmentId: context.resolvedSourceRuntimeEnvironmentId,
      sourceOwner
    })
  }
}
