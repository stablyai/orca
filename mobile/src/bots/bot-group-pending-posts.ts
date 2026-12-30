// Posts sent from this phone that their room doesn't list yet: shown at once, and kept on the phone until
// the computer has them, so neither a refusal nor a closed app loses one.
import { useEffect, useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../src/shared/collections/listener-set'
import type { PendingNativeChatImage } from '../session/native-chat/composer/attachments/mobile-native-chat-image-attachment'
import {
  claimMobileNativeChatInFlightSends,
  registerSavedMobileNativeChatInFlightSends,
  restoredImages,
  settleMobileNativeChatInFlightSend,
  useMobileNativeChatSavedInFlightVersion
} from '../session/native-chat/composer/delivery/mobile-native-chat-in-flight-sends'
import { saveMobileNativeChatDraft } from '../session/native-chat/composer/drafts/mobile-native-chat-draft-persistence'

export type PendingBotGroupPost = {
  /** The message id every attempt sends, so the computer never posts it twice. */
  id: string
  text: string
  images: readonly PendingNativeChatImage[]
  createdAt: number
  failed: boolean
}

const NO_POSTS: readonly PendingBotGroupPost[] = []
// By the room's draft key, so a post outlives the room's page.
const posts = new Map<string, readonly PendingBotGroupPost[]>()
const listeners = createListenerSet()

function change(
  key: string,
  next: (held: readonly PendingBotGroupPost[]) => readonly PendingBotGroupPost[]
): void {
  posts.set(key, next(posts.get(key) ?? NO_POSTS))
  listeners.notify()
}

export function addPendingBotGroupPost(key: string, post: PendingBotGroupPost): void {
  change(key, (held) => [...held.filter(({ id }) => id !== post.id), post])
  registerSavedMobileNativeChatInFlightSends(key, [
    {
      id: post.id,
      kind: 'structured',
      text: post.text,
      skills: [],
      images: post.images.map(({ path }) => ({ path })),
      files: [],
      sessionId: null,
      // Matches a chat's own echo, which a room doesn't need; a second copy could outgrow the store.
      normalizedText: '',
      baselineTailMessageId: null
    }
  ])
  saveMobileNativeChatDraft(key, 'immediate')
}

export function markPendingBotGroupPost(key: string, id: string, failed: boolean): void {
  change(key, (held) => held.map((post) => (post.id === id ? { ...post, failed } : post)))
}

/** The room lists it, or its words went back to the box. */
export function dropPendingBotGroupPost(key: string, id: string): void {
  change(key, (held) => held.filter((post) => post.id !== id))
  settleMobileNativeChatInFlightSend(id)
}

export function usePendingBotGroupPosts(key: string): readonly PendingBotGroupPost[] {
  const savedVersion = useMobileNativeChatSavedInFlightVersion()
  useEffect(() => {
    for (const { id, text, images } of claimMobileNativeChatInFlightSends(
      (scope) => scope === key
    )) {
      // One this launch didn't send was cut off by the app closing.
      if (!posts.get(key)?.some((post) => post.id === id)) {
        change(key, (held) => [
          ...held,
          { id, text, images: restoredImages(images), createdAt: Date.now(), failed: true }
        ])
      }
    }
  }, [key, savedVersion])
  const read = () => posts.get(key) ?? NO_POSTS
  return useSyncExternalStore(listeners.subscribe, read, read)
}
