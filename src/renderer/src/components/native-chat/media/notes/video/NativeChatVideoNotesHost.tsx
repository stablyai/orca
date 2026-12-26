import { useEffect, useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { NativeChatMediaViewer } from '../NativeChatMediaViewer'
import { nativeChatSentNotesNumberMax } from '../native-chat-media-notes'
import { nativeChatNotesPrimaryDestination } from '../native-chat-notes-handoff'
import {
  closeNativeChatVideoNotes,
  holdNativeChatVideoNotesHost,
  useNativeChatVideoNotesRequest
} from './native-chat-video-notes-request'
import { useNativeChatVideoSrc } from './use-native-chat-video-src'

/** The notes viewer for a video a link in this chat opened. It lives with the chat surface, not
 *  the message row, so a row that scrolls away or is replaced leaves it open. */
export function NativeChatVideoNotesHost({
  root
}: {
  root: React.RefObject<HTMLElement | null>
}): React.JSX.Element | null {
  const t = useTranslate()
  const request = useNativeChatVideoNotesRequest(root)
  useEffect(() => {
    const element = root.current
    return element ? holdNativeChatVideoNotesHost(element) : undefined
  }, [root])
  // The chat's message box is found from here: inside the chat, wherever the link went.
  const opener = useMemo(() => ({ current: request?.root ?? null }), [request])
  // Numbering goes on after the notes already in the message (a second pass over the same video,
  // or notes on an image), read from its text as for an image chip: nothing else is stored.
  const offset = useMemo(() => {
    const scopeKey = request ? nativeChatNotesPrimaryDestination(request.root)?.scopeKey : null
    return scopeKey ? nativeChatSentNotesNumberMax(readNativeChatComposerDraft(scopeKey).text) : 0
  }, [request])
  const { src, failed, folder, checked } = useNativeChatVideoSrc(request?.path ?? null)
  // A folder named like a video opens where the link would have taken it: as a folder.
  useEffect(() => {
    if (request && folder) {
      closeNativeChatVideoNotes(request)
      request.openInEditor()
    }
  }, [request, folder])
  // Shown once the path is known not to be a folder, so one named like a video never flashes the
  // viewer; a slow read then shows "Loading video…" in it, with Esc to close.
  if (!request || folder || !checked) {
    return null
  }
  return (
    <NativeChatMediaViewer
      open
      onOpenChange={(open) => {
        if (!open) {
          closeNativeChatVideoNotes(request)
        }
      }}
      kind="video"
      src={failed ? null : src}
      title={request.title}
      source={{ path: request.path }}
      opener={opener}
      offset={offset}
      onOpenInEditor={request.openInEditor}
      fallback={
        <span className="text-sm text-media-canvas-foreground">
          {failed
            ? t('components.native-chat.notes.videoUnavailable', 'This video can’t be played here.')
            : t('components.native-chat.notes.videoLoading', 'Loading video…')}
        </span>
      }
    />
  )
}
