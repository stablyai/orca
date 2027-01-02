import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import type { NativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'

const holdsTask = ({ text, images }: NativeChatComposerDraft): boolean =>
  images.length > 0 || text.trim() !== ''

/** One yes or no about what is written, so typing renders only what it changes; no without a scope. */
export function useStartPageTaskFact(
  draftScopeKey: string | null,
  read: (task: NativeChatComposerDraft) => boolean
): boolean {
  const subscribe = useCallback(
    (listener: () => void) =>
      draftScopeKey ? subscribeToNativeChatComposerDraft(draftScopeKey, listener) : () => {},
    [draftScopeKey]
  )
  return useSyncExternalStore(
    subscribe,
    () => draftScopeKey !== null && read(readNativeChatComposerDraft(draftScopeKey))
  )
}

/** What is written in the page's chat box, which keeps it itself; null where the form is a dialog. */
export function useStartPageTask(draftScopeKey: string | null, initialTask: string | undefined) {
  const box = useRef<NativeChatComposerHandle>(null)
  const seeded = useRef(false)
  useLayoutEffect(() => {
    if (draftScopeKey && initialTask && !seeded.current) {
      seeded.current = true
      updateNativeChatComposerDraft(draftScopeKey, { text: initialTask }, 'immediate')
    }
  }, [draftScopeKey, initialTask])
  return { box, hasTask: useStartPageTaskFact(draftScopeKey, holdsTask) }
}
