import { NATIVE_CHAT_ROOT_SELECTOR } from '@/lib/text-input/paste/native-chat-paste-request'
import {
  isNativeChatTextKey,
  shouldRedirectNativeChatTyping,
  type KeyboardRedirectEvent
} from './native-chat-typing-redirect'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

// Longer than a pause to think mid-sentence, about as long as it takes to read a question.
export const TYPING_QUIET_MS = 3000
export const PROMPT_CARD_WANTS_FOCUS_SELECTOR = '[data-native-chat-prompt-card-focus]'

// Chat roots where a card takes over from a composer holding unsent text in the current commit.
const rootsLeftMidDraft = new WeakSet<Element>()
// Cards that took over from such a composer, wherever focus was; typing on them starts no reply.
const cardsShownPastDraft = new WeakSet<Element>()
// When each chat root's composer last took a text key; no wait by itself, as that message may be sent.
const composerTypedAt = new WeakMap<Element, { at: number; inIme: boolean }>()
// The guard survives a card remount but stops adding text after a shortcut or a cursor move.
const interruptedMessages = new WeakMap<Element, { at: number; edit?: (text: string) => void }>()
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Dead'])

export function noteComposerKey(event: KeyboardRedirectEvent): void {
  const root =
    event.target instanceof Element ? event.target.closest(NATIVE_CHAT_ROOT_SELECTOR) : null
  if (root && (event.key === 'Backspace' || isNativeChatTextKey(event, isMacPlatform()))) {
    composerTypedAt.set(root, { at: performance.now(), inIme: isImeOwnedKeyboardEvent(event) })
  }
}

/** A reused pane keeps the short digit guard, but loses access to the previous editor. */
export function releaseInterruptedDraft(root: Element | null): void {
  if (root) {
    composerTypedAt.delete(root)
    const message = interruptedMessages.get(root)
    if (message) {
      message.edit = undefined
    }
  }
}

function markLeftMidDraft(root: Element): void {
  rootsLeftMidDraft.add(root)
  queueMicrotask(() => {
    rootsLeftMidDraft.delete(root)
    const card = root.querySelector(PROMPT_CARD_WANTS_FOCUS_SELECTOR)
    if (card) {
      cardsShownPastDraft.add(card)
    }
  })
}

/** A composer held below an open card goes away; a click may have moved focus out of it before. */
export function noteHeldComposerLeaving(root: Element | null, draft: string): void {
  if (root && draft.trim() !== '') {
    markLeftMidDraft(root)
  }
}

/** A card replacing a focused draft must not put its keys on an answer. */
export function noteComposerLeavingWithDraft(
  active: Element | null,
  draft: string,
  edit?: (text: string) => void
): void {
  const root = active?.closest(NATIVE_CHAT_ROOT_SELECTOR)
  if (!root) {
    return
  }
  const last = composerTypedAt.get(root)
  releaseInterruptedDraft(root)
  if (draft.trim() === '') {
    interruptedMessages.delete(root)
    return
  }
  markLeftMidDraft(root)
  if (last && performance.now() - last.at < TYPING_QUIET_MS) {
    // An interrupted IME may deliver the keys of a candidate as bare letters.
    interruptedMessages.set(root, { at: last.at, edit: last.inIme ? undefined : edit })
  }
  queueMicrotask(() => {
    if (
      !root.contains(document.activeElement) ||
      !document.activeElement?.matches(PROMPT_CARD_WANTS_FOCUS_SELECTOR)
    ) {
      releaseInterruptedDraft(root)
      // The mount effect can re-run without removing the focused editor.
      if (last && active === document.activeElement) {
        composerTypedAt.set(root, last)
      }
    }
  })
}

export function replacesComposerMidDraft(card: HTMLElement): boolean {
  const root = card.closest(NATIVE_CHAT_ROOT_SELECTOR)
  return root !== null && rootsLeftMidDraft.has(root)
}

export function tookOverPastDraft(card: HTMLElement): boolean {
  return cardsShownPastDraft.has(card)
}

function interruptedText(event: KeyboardEvent): string | null {
  if (event.defaultPrevented || isImeOwnedKeyboardEvent(event)) {
    return null
  }
  if (!event.ctrlKey && !event.metaKey && !event.altKey) {
    if (event.key === 'Backspace') {
      return ''
    }
    if (event.key === 'Enter' && event.shiftKey) {
      return '\n'
    }
  }
  return event.key.length === 1 && shouldRedirectNativeChatTyping(event, isMacPlatform())
    ? event.key
    : null
}

export function continueInterruptedMessage(card: HTMLElement, event: KeyboardEvent): void {
  const root = card.closest(NATIVE_CHAT_ROOT_SELECTOR)
  const message = root && interruptedMessages.get(root)
  if (!message) {
    return
  }
  const now = performance.now()
  if (event.target !== card || now - message.at >= TYPING_QUIET_MS) {
    interruptedMessages.delete(root)
    return
  }
  const text = interruptedText(event)
  if (text === null) {
    if (!MODIFIER_KEYS.has(event.key)) {
      message.edit = undefined
    }
    return
  }
  event.preventDefault()
  // Digits do not restart the wait, so pressing one again to answer soon works.
  if (!/^[1-9]$/.test(event.key)) {
    message.at = now
  }
  message.edit?.(text)
}

/** The person clicked, stepped or folded the card: from here the keys are for it. */
export function endInterruptedMessage(card: HTMLElement | null): void {
  const root = card?.closest(NATIVE_CHAT_ROOT_SELECTOR)
  if (root) {
    interruptedMessages.delete(root)
  }
}
