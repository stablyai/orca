import { useEffect, useLayoutEffect, useSyncExternalStore, type RefObject } from 'react'
import {
  noteHeldComposerLeaving,
  TYPING_QUIET_MS
} from '@/lib/text-input/focus/native-chat-prompt-card-draft-handoff'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { isNativeChatComposerComposing } from './native-chat-composer-mount'

const quietTimers = new Map<string, ReturnType<typeof setTimeout>>()
const heldScopes = new Set<string>()
const listeners = new Set<() => void>()

/** `key` is a key that is not the IME's own: it extends IME typing but does not start it. */
export function noteNativeChatImeTyping(scopeKey: string, source: 'ime' | 'key'): void {
  const timer = quietTimers.get(scopeKey)
  if (timer === undefined && source === 'key') {
    return
  }
  clearTimeout(timer)
  quietTimers.set(scopeKey, setTimeout(endWhenSettled, TYPING_QUIET_MS, scopeKey))
}

function endWhenSettled(scopeKey: string): void {
  // Choosing a candidate can take longer than the wait.
  if (isNativeChatComposerComposing(scopeKey)) {
    noteNativeChatImeTyping(scopeKey, 'ime')
    return
  }
  quietTimers.delete(scopeKey)
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Only a text field can take IME input, so a card must not replace the composer while one types. */
export function shouldHoldNativeChatComposerForIme(scopeKey: string): boolean {
  return (
    quietTimers.has(scopeKey) &&
    // A message sent just before the card opened leaves nothing to protect.
    (heldScopes.has(scopeKey) ||
      isNativeChatComposerComposing(scopeKey) ||
      readNativeChatComposerDraft(scopeKey).text.trim() !== '')
  )
}

export function useNativeChatComposerImeHold(scopeKey: string, cardShown: boolean): boolean {
  const held = useSyncExternalStore(
    subscribe,
    () => cardShown && shouldHoldNativeChatComposerForIme(scopeKey)
  )
  useEffect(() => {
    if (!held) {
      return
    }
    heldScopes.add(scopeKey)
    return () => {
      heldScopes.delete(scopeKey)
    }
  }, [held, scopeKey])
  return held
}

/** When the hold ends over an unsent message, the card must not put focus on an answer. */
export function useNativeChatHeldComposerHandoff(
  rootRef: RefObject<HTMLElement | null>,
  scopeKey: string,
  held: boolean
): void {
  useLayoutEffect(() => {
    if (!held) {
      return
    }
    const root = rootRef.current
    // Layout cleanup runs before the card's focus effect in the same commit.
    return () => noteHeldComposerLeaving(root, readNativeChatComposerDraft(scopeKey).text)
  }, [held, rootRef, scopeKey])
}
