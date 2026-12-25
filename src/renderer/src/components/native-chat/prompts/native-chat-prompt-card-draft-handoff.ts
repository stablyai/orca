import { NATIVE_CHAT_ROOT_SELECTOR } from '@/components/native-chat/paste/native-chat-paste-request'
import {
  isNativeChatTextKey,
  shouldRedirectNativeChatTyping,
  type KeyboardRedirectEvent
} from '../composer/focus/native-chat-typing-redirect'
import { isMacPlatform } from '../pane/routing/native-chat-shortcut'

// Longer than a pause to think mid-sentence, about as long as it takes to read a question.
const TYPING_QUIET_MS = 3000

// Chat roots whose focused composer, holding unsent text, went away in the current commit.
const rootsLeftMidDraft = new WeakSet<Element>()
// When each chat root's composer last took a text key; no wait by itself, as that message may be sent.
const composerTypedAt = new WeakMap<Element, number>()
// When the draft a card interrupted last took a key; not per card, which can remount as it opens.
const lastTypedAt = new WeakMap<Element, number>()

export function noteComposerKey(event: KeyboardRedirectEvent): void {
  const root =
    event.target instanceof Element ? event.target.closest(NATIVE_CHAT_ROOT_SELECTOR) : null
  if (root && (event.key === 'Backspace' || isNativeChatTextKey(event, isMacPlatform()))) {
    composerTypedAt.set(root, performance.now())
  }
}

/** Called as a composer unmounts: a card replacing a focused draft must not put its keys on an answer. */
export function noteComposerLeavingWithDraft(active: Element | null, draft: string): void {
  const root = active?.closest(NATIVE_CHAT_ROOT_SELECTOR)
  if (!root || draft.trim() === '') {
    return
  }
  rootsLeftMidDraft.add(root)
  const typedAt = composerTypedAt.get(root)
  if (typedAt !== undefined) {
    lastTypedAt.set(root, typedAt)
    // Used once: the next card in a run must not revive a wait the person has ended.
    composerTypedAt.delete(root)
  }
  // Only a card mounted in the same commit is replacing that composer.
  queueMicrotask(() => rootsLeftMidDraft.delete(root))
}

export function replacesComposerMidDraft(card: HTMLElement): boolean {
  const root = card.closest(NATIVE_CHAT_ROOT_SELECTOR)
  return root !== null && rootsLeftMidDraft.has(root)
}

/** Keys go on with the message while the card itself holds focus and typing has not paused. */
export function continuesInterruptedMessage(card: HTMLElement, event: KeyboardEvent): boolean {
  const root = card.closest(NATIVE_CHAT_ROOT_SELECTOR)
  if (!root) {
    return false
  }
  // Tab or an arrow has moved focus on: from here the keys are for the card.
  if (event.target !== card) {
    lastTypedAt.delete(root)
    return false
  }
  const now = performance.now()
  if (now - (lastTypedAt.get(root) ?? -Infinity) >= TYPING_QUIET_MS) {
    return false
  }
  const typed = event.key === 'Backspace' || shouldRedirectNativeChatTyping(event, isMacPlatform())
  // Digits do not restart the wait, so pressing one again to answer soon works.
  if (typed && !/^[1-9]$/.test(event.key)) {
    lastTypedAt.set(root, now)
  }
  return true
}

/** The person clicked the card or stepped its questions: from here the keys are for it. */
export function endInterruptedMessage(card: HTMLElement | null): void {
  const root = card?.closest(NATIVE_CHAT_ROOT_SELECTOR)
  if (root) {
    lastTypedAt.delete(root)
  }
}
