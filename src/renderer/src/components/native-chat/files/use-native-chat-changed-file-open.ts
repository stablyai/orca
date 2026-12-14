import { useAppStore } from '@/store/index'
import { captureEditorOpenLinkIntent } from '@/store/slices/editor/tabs/editor-open-target-group'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import {
  nativeChatTurnDiffEditFile,
  type NativeChatTurnDiffFile
} from '../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useWorkspaceFileBrowserActionPredicate } from '@/lib/browser/documents/file-preview'
import { changedFileOpenLabel } from '@/lib/files/open/changed-file-view'
import { isHtmlFilePath } from '@/components/terminal-pane/links/files/local-html-file-destinations'
import { createNativeChatFileHref } from '../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { useNativeChatFileOpen } from '../links/actions/native-chat-link-click-context'
import type { NativeChatFileCardAction } from './NativeChatFileCard'

export function useNativeChatChangedFileOpen(
  file: NativeChatTurnDiffFile
): NativeChatFileCardAction | null {
  const { path } = file
  const review = useAppStore((s) => s.settings?.nativeChatOpenTurnDiffToSide === true)
  const exists = !file.deleted
  const t = useTranslate()
  const opener = useNativeChatFileOpen()
  const href = createNativeChatFileHref(path, 'literal')
  const absolutePath = useMemo(() => opener?.resolvePath(href) ?? null, [href, opener])
  // A deleted file has nothing to open, so it never asks whether it opens as a page.
  const page = !review && exists && absolutePath !== null && isHtmlFilePath(absolutePath)
  // Subscribes only for pages, so the label follows the same capability the click re-checks.
  const canShowPage = useWorkspaceFileBrowserActionPredicate(
    page && opener ? opener.worktreeId : null
  )
  if (opener && review) {
    const label = t('gitGraph.openDiff', 'Open diff')
    return {
      label,
      tooltip: t('components.native-chat.turnDiff.showDiff', 'Show diff: {{path}}', { path }),
      onOpen: () => {
        const state = useAppStore.getState()
        const { worktreeId, sourceTabId, runtimeEnvironmentId } = opener
        const intent = captureEditorOpenLinkIntent(state, worktreeId, sourceTabId)
        const filePath = absolutePath ?? path
        // Recorded edits still describe this turn after later edits, commits or deletions.
        const turnPatches = file.edits.flatMap((edit) => {
          const patch = nativeChatTurnDiffEditFile(edit)
          return patch ? [{ order: edit.order, patch }] : []
        })
        const id = JSON.stringify([
          'turn-diff',
          worktreeId,
          sourceTabId,
          file.edits[0]?.target.messageId,
          filePath
        ])
        state.openFileForLink(
          {
            worktreeId,
            runtimeEnvironmentId,
            filePath,
            relativePath: path,
            language: detectLanguage(filePath),
            mode: 'diff',
            readOnly: true,
            turnPatches
          },
          { reopenId: id },
          intent && { ...intent, rightOnly: true }
        )
      }
    }
  }
  if (!opener || !exists) {
    return null
  }
  const label = changedFileOpenLabel(
    page && canShowPage(absolutePath) ? 'orca-browser' : 'editor',
    t
  )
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
