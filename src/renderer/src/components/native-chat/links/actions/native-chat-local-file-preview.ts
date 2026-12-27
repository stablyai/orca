import { filePreviewForPath } from '#shared/file-preview/file-preview-kind'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { openDetectedFilePath } from '@/components/terminal-pane/links/files/terminal-file-open-routing'
import { resolveNativeChatHttpLinkSourceOwner } from '@/lib/browser/navigation/native-chat-http-link-source-owner'
import { isHtmlFilePath } from '@/lib/files/open/local-html-file-destinations'
import { useAppStore } from '@/store/index'
import type { NativeChatResolvedFileLink } from './native-chat-file-link'
import type { NativeChatFileLinkContext } from './native-chat-file-link-context'
import { nativeChatFileOpenDeps } from './native-chat-link-target-actions'

/** A preference for plain clicks only. Keep remote owners on the existing preview or download path. */
export function tryOpenLocalChatPreview(
  target: NativeChatResolvedFileLink | null,
  context: NativeChatFileLinkContext | null
): boolean {
  const state = useAppStore.getState()
  if (
    !state.settings?.nativeChatSystemFilePreviews ||
    !context ||
    !target ||
    target.isDirectoryHint ||
    context.runtimeEnvironmentId ||
    context.wslMove ||
    isPairedWebClientWindow() ||
    (!isHtmlFilePath(target.absolutePath) &&
      filePreviewForPath(target.absolutePath)?.kind !== 'image') ||
    resolveNativeChatHttpLinkSourceOwner(state, context.worktreeId).kind !== 'local'
  ) {
    return false
  }

  openDetectedFilePath(target.absolutePath, target.line, target.column, {
    ...nativeChatFileOpenDeps(target, context),
    openWithSystemDefault: true,
    // HTML normally toggles the primary browser on Shift. Here the destination is explicit.
    browserDestination: 'system'
  })
  return true
}
