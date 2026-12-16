import { useMemo } from 'react'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { useTranslate } from '@/i18n/use-translate'
import { useWorkspaceFileBrowserActionPredicate } from '@/lib/browser/documents/file-preview'
import { changedFileOpenLabel } from '@/lib/files/open/changed-file-view'
import { getRelativePathInsideRoot } from '@/lib/path'
import { isHtmlFilePath } from '@/components/terminal-pane/links/files/local-html-file-destinations'
import { createNativeChatFileHref } from '../../../../../shared/native-chat/file-access/native-chat-href-routing'
import type { NativeChatTurnDiffFile } from '../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import { useNativeChatFileOpen } from '../links/actions/native-chat-link-click-context'
import type { NativeChatFileCardAction } from './NativeChatFileCard'

/** Opens a changed file as its turn's diff where the turn's checkpoints survive, else as its current version; null where this chat cannot open files, or the turn deleted it. */
export function useNativeChatChangedFileOpen(
  file: NativeChatTurnDiffFile,
  /** The message that opened the file's turn; its checkpoint is where the diff starts. */
  turnKey: string | undefined
): NativeChatFileCardAction | null {
  const t = useTranslate()
  const opener = useNativeChatFileOpen()
  const href = createNativeChatFileHref(file.path, 'literal')
  const absolutePath = useMemo(() => opener?.resolvePath(href) ?? null, [href, opener])
  // Why: a checkpoint holds only files under the chat's worktree; one outside it keeps opening as before.
  const insideWorktree = Boolean(
    absolutePath !== null && getRelativePathInsideRoot(absolutePath, opener?.worktreePath ?? null)
  )
  const turnDiffBounds = turnKey && insideWorktree ? opener?.turnDiffBounds : undefined
  const openTurnDiff = opener?.openTurnDiff
  // A deleted file has nothing to open, so it never asks whether it opens as a page.
  const page =
    !turnDiffBounds && !file.deleted && absolutePath !== null && isHtmlFilePath(absolutePath)
  // Subscribes only for pages, so the label follows the same capability the click re-checks.
  const canShowPage = useWorkspaceFileBrowserActionPredicate(
    page && opener ? opener.worktreeId : null
  )
  if (!opener || file.deleted) {
    return null
  }
  if (turnDiffBounds && openTurnDiff) {
    return {
      label: t('components.native-chat.turnDiff.openTurnDiff', 'Open turn diff'),
      tooltip: t(
        'components.native-chat.turnDiff.openTurnDiffCopy',
        "This turn's change, or the current version once its checkpoints are gone"
      ),
      onOpen: () => {
        // Why: a file opened while this row's bounds are being read is the newer click.
        const isCurrentRequest = beginLinkOpenRequest()
        // An older host or a failed read leaves the row opening what it always did.
        const bounds = turnKey ? turnDiffBounds(turnKey).catch(() => null) : Promise.resolve(null)
        void bounds.then((turnDiff) => {
          if (!isCurrentRequest()) {
            return
          }
          if (turnDiff) {
            openTurnDiff(href, turnDiff)
          } else {
            opener.open(href, { destination: opener.destinationFor(href) })
          }
        })
      }
    }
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
