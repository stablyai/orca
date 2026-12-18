import { useEffect, useMemo, useRef, useState } from 'react'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { useTranslate } from '@/i18n/use-translate'
import { useWorkspaceFileBrowserActionPredicate } from '@/lib/browser/documents/file-preview'
import { changedFileOpenLabel } from '@/lib/files/open/changed-file-view'
import { getRelativePathInsideRoot } from '@/lib/path'
import { isHtmlFilePath } from '@/components/terminal-pane/links/files/local-html-file-destinations'
import { createNativeChatFileHref } from '../../../../../shared/native-chat/file-access/native-chat-href-routing'
import type { NativeChatTurnDiffFile } from '../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import { useNativeChatFileOpen } from '../links/actions/native-chat-link-click-context'
import { nativeChatLinkRoot } from '../media/notes/video/native-chat-video-link'
import type { NativeChatFileCardAction } from './NativeChatFileCard'

// A click this short needs no feedback; a slower one disables the row until it settles.
const OPEN_FEEDBACK_DELAY_MS = 100

/** Opens a changed file as its turn's diff where the turn's checkpoints hold it, else as its current version; null where this chat cannot open files, or the turn deleted it. */
export function useNativeChatChangedFileOpen(
  file: NativeChatTurnDiffFile,
  /** The message that opened the file's turn; its checkpoint is where the diff starts. */
  turnKey: string | undefined
): NativeChatFileCardAction | null {
  const t = useTranslate()
  const opener = useNativeChatFileOpen()
  const [pending, setPending] = useState(false)
  // Each click owns one timer, and the row stays pending until its last click settles.
  const feedbackTimers = useRef(new Set<ReturnType<typeof setTimeout>>())
  const pendingClicks = useRef(0)
  useEffect(
    () => () => {
      for (const timer of feedbackTimers.current) {
        clearTimeout(timer)
      }
    },
    []
  )
  const href = createNativeChatFileHref(file.path, 'literal')
  const absolutePath = useMemo(() => opener?.resolvePath(href) ?? null, [href, opener])
  // Why: a checkpoint holds only files under the chat's worktree; one outside it keeps opening as before.
  const relativePath =
    absolutePath !== null
      ? (getRelativePathInsideRoot(absolutePath, opener?.worktreePath ?? null)?.replace(
          /\\/g,
          '/'
        ) ?? null)
      : null
  const turnDiffBounds = turnKey && relativePath !== null ? opener?.turnDiffBounds : undefined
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
  if (relativePath !== null && turnKey && turnDiffBounds && openTurnDiff) {
    return {
      label: t('components.native-chat.turnDiff.openTurnDiff', 'Open turn diff'),
      tooltip: t(
        'components.native-chat.turnDiff.openTurnDiffCopy',
        "This turn's diff, or the current version when that diff is unavailable"
      ),
      pending,
      onOpen: (event) => {
        // The newest click owns the open; an older row's late bounds must not open over it.
        const isCurrentRequest = beginLinkOpenRequest()
        // Why: taken at the click, as the row itself can leave the transcript while its bounds are pending.
        const chatRoot = nativeChatLinkRoot(event.currentTarget)
        const shown = chatShown(chatRoot)
        pendingClicks.current += 1
        const timer = setTimeout(() => {
          feedbackTimers.current.delete(timer)
          if (pendingClicks.current > 0) {
            setPending(true)
          }
        }, OPEN_FEEDBACK_DELAY_MS)
        feedbackTimers.current.add(timer)
        // A host without the file's checkpoints leaves the row opening what it always did.
        const bounds = turnDiffBounds(turnKey, relativePath).catch(() => null)
        void bounds.then((turnDiff) => {
          clearTimeout(timer)
          feedbackTimers.current.delete(timer)
          pendingClicks.current -= 1
          if (pendingClicks.current === 0) {
            setPending(false)
          }
          if (!isCurrentRequest()) {
            return
          }
          // Why: a chat closed or sent to the background must not come back through a late open; its pane
          // stays on the page for a moment after another chat takes it over, and one switched away from and
          // back to is still a different visit.
          const now = shown && chatShown(chatRoot)
          if (!shown || !now || now.generation !== shown.generation) {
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

/**
 * The visit a pane is on, or null where it shows no chat: a pane kept mounted but out of view is marked inert.
 */
function chatShown(chatRoot: HTMLElement | null): { generation: string } | null {
  if (
    chatRoot === null ||
    !chatRoot.isConnected ||
    chatRoot.closest('[aria-hidden="true"], [inert]') !== null
  ) {
    return null
  }
  const { nativeChatConversationGeneration: generation } = chatRoot.dataset
  return generation === undefined ? null : { generation }
}
