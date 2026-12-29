import { NATIVE_CHAT_ROOT_SELECTOR } from '@/lib/text-input/paste/native-chat-paste-request'
import {
  isNativeChatTextKey,
  shouldRedirectNativeChatTyping,
  type KeyboardRedirectEvent
} from './native-chat-typing-redirect'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

// Longer than a pause to think mid-sentence, about as long as it takes to read a question.
const TYPING_QUIET_MS = 3000

// Chat roots whose focused composer, holding unsent text, went away in the current commit.
const rootsLeftMidDraft = new WeakSet<Element>()
// When each chat root's composer last took a text key; no wait by itself, as that message may be sent.
const composerTypedAt = new WeakMap<Element, { at: number; inIme: boolean }>()
type InterruptedMessage = {
  /** When it last took a key. */
  typedAt: number
  /** Typed since the card opened. */
  typed: string
  /** Puts `typed` after the draft; undefined where it would not follow what was typed before. */
  goOn: ((typed: string) => void) | undefined
}
// The message a card interrupted; not per card, which can remount as it opens.
const interruptedMessages = new WeakMap<Element, InterruptedMessage>()

export function noteComposerKey(event: KeyboardRedirectEvent): void {
  const root =
    event.target instanceof Element ? event.target.closest(NATIVE_CHAT_ROOT_SELECTOR) : null
  if (root && (event.key === 'Backspace' || isNativeChatTextKey(event, isMacPlatform()))) {
    composerTypedAt.set(root, { at: performance.now(), inIme: isImeOwnedKeyboardEvent(event) })
  }
}

/** Called as a composer unmounts: a card replacing a focused draft must not put its keys on an answer.
 *  `goOn` puts what is typed on the card meanwhile after the draft. */
export function noteComposerLeavingWithDraft(
  active: Element | null,
  draft: string,
  goOn?: (typed: string) => void
): void {
  const root = active?.closest(NATIVE_CHAT_ROOT_SELECTOR)
  if (!root || draft.trim() === '') {
    return
  }
  rootsLeftMidDraft.add(root)
  const last = composerTypedAt.get(root)
  if (last) {
    // An input method's keys reach a card as bare letters, not as the words they stand for.
    interruptedMessages.set(root, {
      typedAt: last.at,
      typed: '',
      goOn: last.inIme ? undefined : goOn
    })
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

/** Keys go on with the message, and into its draft, while the card itself holds focus and typing has
 *  not paused. */
export function passInterruptedMessageKeys(card: HTMLElement): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    const root = card.closest(NATIVE_CHAT_ROOT_SELECTOR)
    const message = root && interruptedMessages.get(root)
    if (!message) {
      return
    }
    // Tab or an arrow has moved focus on: from here the keys are for the card.
    if (event.target !== card) {
      interruptedMessages.delete(root)
      return
    }
    const now = performance.now()
    const erases = event.key === 'Backspace'
    const breaksLine = event.key === 'Enter' && event.shiftKey
    if (
      now - message.typedAt >= TYPING_QUIET_MS ||
      !(erases || breaksLine || shouldRedirectNativeChatTyping(event, isMacPlatform()))
    ) {
      return
    }
    event.preventDefault()
    // Digits do not restart the wait, so pressing one again to answer soon works.
    if (!/^[1-9]$/.test(event.key)) {
      message.typedAt = now
    }
    const typed = breaksLine ? '\n' : event.key
    if (erases || typed.length === 1) {
      message.typed = erases ? message.typed.slice(0, -1) : message.typed + typed
      message.goOn?.(message.typed)
    }
  }
  // A click on the question's text leaves focus on the card, so the next key cannot tell.
  const onPointerDown = (): void => endInterruptedMessage(card)
  card.addEventListener('keydown', onKeyDown)
  card.addEventListener('pointerdown', onPointerDown)
  return () => {
    card.removeEventListener('keydown', onKeyDown)
    card.removeEventListener('pointerdown', onPointerDown)
  }
}

/** The person clicked, stepped or folded the card: from here the keys are for it. */
export function endInterruptedMessage(card: HTMLElement | null): void {
  const root = card?.closest(NATIVE_CHAT_ROOT_SELECTOR)
  if (root) {
    interruptedMessages.delete(root)
  }
}
