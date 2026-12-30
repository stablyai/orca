// A room post whose window left before the answer: the room may already hold it, so it is kept word
// for word under its id, beside the box's draft, until the room answers for that id.
import { useEffect } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { journalUnconfirmed } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'

const waitingScopeOf = (draftScope: string): string => `${draftScope}:waiting`

export function keepWaitingBotGroupPost(
  draftScope: string,
  post: { messageId: string; text: string; images: readonly string[] }
): void {
  const images = post.images.map((path) => ({ id: path, path }))
  updateNativeChatComposerDraft(waitingScopeOf(draftScope), { ...post, images }, 'immediate')
  journalUnconfirmed()
}

/** Ends the wait if this post was the one waiting; a refused one is not in the room, so its words
 *  go back to the box. */
export function settleWaitingBotGroupPost(
  draftScope: string,
  messageId: string,
  refused: boolean
): void {
  const scope = waitingScopeOf(draftScope)
  const { messageId: waitingId, text, images } = readNativeChatComposerDraft(scope)
  if (waitingId !== messageId) {
    return
  }
  updateNativeChatComposerDraft(scope, { text: '', images: [] }, 'immediate')
  if (refused) {
    appendToNativeChatComposerDraft(draftScope, { text, images }, undefined, undefined, true)
  }
}

/** Asks again for the post an earlier window left waiting, as that window would have. */
export function useResumeWaitingBotGroupPost(
  draftScope: string,
  roomReady: boolean,
  post: (text: string, images: string[], messageId: string) => unknown
): void {
  const scope = waitingScopeOf(draftScope)
  const resume = useLatestHandler((): void => {
    const { messageId, text, images } = readNativeChatComposerDraft(scope)
    if (messageId) {
      const paths = images.map(({ path }) => path)
      void post(text, paths, messageId)
    }
  })
  useEffect(() => {
    if (!roomReady) {
      return undefined
    }
    resume()
    return subscribeToNativeChatComposerDraft(scope, resume)
  }, [resume, roomReady, scope])
}
