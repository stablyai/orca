import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import type { NativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'

const NO_TASK: NativeChatComposerDraft = { text: '', images: [] }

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
  const subscribe = useCallback(
    (listener: () => void) =>
      draftScopeKey ? subscribeToNativeChatComposerDraft(draftScopeKey, listener) : () => {},
    [draftScopeKey]
  )
  const draft = useSyncExternalStore(subscribe, () =>
    draftScopeKey ? readNativeChatComposerDraft(draftScopeKey) : NO_TASK
  )
  const { text, images } = draft
  return { box, draft, text, hasTask: images.length > 0 || text.trim() !== '' }
}
