import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useWorkspaceFileBrowserActionPredicate } from '@/lib/browser/documents/file-preview'
import { changedFileOpenLabel, editorChangedFileView } from '@/lib/files/open/changed-file-view'
import { isHtmlFilePath } from '@/components/terminal-pane/links/files/local-html-file-destinations'
import { createNativeChatFileHref } from '../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { useNativeChatFileOpen } from '../links/actions/native-chat-link-click-context'
import type { NativeChatFileCardAction } from './NativeChatFileCard'

/** Opens a changed file's current version; null where this chat cannot open files, or `exists` is false. */
export function useNativeChatChangedFileOpen(
  path: string,
  exists = true
): NativeChatFileCardAction | null {
  const t = useTranslate()
  const opener = useNativeChatFileOpen()
  const href = createNativeChatFileHref(path, 'literal')
  const absolutePath = useMemo(() => opener?.resolvePath(href) ?? null, [href, opener])
  // A deleted file has nothing to open, so it never asks whether it opens as a page.
  const page = exists && absolutePath !== null && isHtmlFilePath(absolutePath)
  // Subscribes only for pages, so the label follows the same capability the click re-checks.
  const canShowPage = useWorkspaceFileBrowserActionPredicate(
    page && opener ? opener.worktreeId : null
  )
  if (!opener || !exists) {
    return null
  }
  const shown =
    page && canShowPage(absolutePath)
      ? 'orca-browser'
      : absolutePath !== null && editorChangedFileView(absolutePath) === 'markdown'
        ? 'markdown-preview'
        : 'editor'
  const label = changedFileOpenLabel(shown, t)
  return {
    label,
    // A card can come from an old turn; the file on disk may have changed or gone since.
    tooltip: t('components.native-chat.tool.openCurrentFile', '{{action}} (current version)', {
      action: label
    }),
    // The click-time capability wins over the rendered label if it changed in between.
    onOpen: () => opener.open(href, { destination: opener.destinationFor(href) })
  }
}
