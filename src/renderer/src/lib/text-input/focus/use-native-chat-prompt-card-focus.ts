import { useLayoutEffect, useRef, type RefObject } from 'react'
import { NATIVE_CHAT_ROOT_SELECTOR } from '@/lib/text-input/paste/native-chat-paste-request'
import { focusAtEnd } from '@/lib/text-input/focus/editable-target'
import { shouldPreserveEditableFocus } from '@/lib/text-input/focus/editable-focus-preservation'
import {
  PROMPT_CARD_WANTS_FOCUS_SELECTOR,
  continueInterruptedMessage,
  endInterruptedMessage,
  replacesComposerMidDraft
} from './native-chat-prompt-card-draft-handoff'

export const PROMPT_CARD_FOCUS_TARGET_SELECTOR =
  '[data-native-chat-prompt-card-focus-target]:not(:disabled)'

/** The card's field while it holds words typed as the answer. */
const PROMPT_CARD_TYPED_WORDS_SELECTOR = '[data-native-chat-prompt-card-words]:not(:disabled)'

/** For a new step: typed words leave the keys to the card, so the next arrow steps on. */
export function focusPromptCardStep(card: HTMLElement): void {
  const target = card.querySelector<HTMLElement>(PROMPT_CARD_FOCUS_TARGET_SELECTOR)
  // Keys typed into a draft the card replaced must not press an answer.
  if (target && !(target instanceof HTMLButtonElement && replacesComposerMidDraft(card))) {
    // A no-options card's answer field or an approval's default: show the ring even after a click.
    focusAtEnd(target, { focusVisible: true })
    return
  }
  // A question card takes focus itself, so no option opens looking picked; it is the key sink.
  card.focus()
}

/** More keys belong to an answer that is being typed: a Space must not press a button, nor a digit pick an option. */
export function focusPromptCard(card: HTMLElement): void {
  const words = card.querySelector<HTMLElement>(PROMPT_CARD_TYPED_WORDS_SELECTOR)
  // Keys meant for a draft the card replaced must not join the answer.
  if (words && !replacesComposerMidDraft(card)) {
    focusAtEnd(words, { preventScroll: true })
  } else {
    focusPromptCardStep(card)
  }
}

/** Focus the shown card requesting it unless keep already names a control inside it; return false when ineligible. */
export function focusNativeChatPromptCard(root: Element, keep: Element | null): boolean {
  const card = Array.from(
    root.querySelectorAll<HTMLElement>(PROMPT_CARD_WANTS_FOCUS_SELECTOR)
  ).find((candidate) => !candidate.closest('[hidden], [inert]'))
  if (!card || (keep !== card && card.contains(keep))) {
    return false
  }
  focusPromptCard(card)
  return true
}

export function isInNativeChatPaneOf(card: HTMLElement | null, element: Element | null): boolean {
  return (
    !element ||
    element === document.body ||
    card?.closest('.native-chat-pane-shell') === element ||
    Boolean(card?.closest(NATIVE_CHAT_ROOT_SELECTOR)?.contains(element)) ||
    // A surface outside chat that shows the card (an item page) names its own key scope.
    Boolean(card?.closest('[data-native-chat-prompt-scope]')?.contains(element))
  )
}

/** A held key's auto-repeat must not press the button focus landed on; only a fresh press activates one. */
function guardPromptCardKeys(card: HTMLElement): () => void {
  // Space activates on keyup, so it counts only after a fresh keydown on that same button.
  let spacePressedOn: EventTarget | null = null
  const onPointerDown = (): void => endInterruptedMessage(card)
  const onKeyDown = (event: KeyboardEvent): void => {
    continueInterruptedMessage(card, event)
    if (!(event.target instanceof HTMLButtonElement)) {
      return
    }
    if (event.key === ' ' && !event.repeat) {
      spacePressedOn = event.target
    }
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault()
    }
  }
  const onKeyUp = (event: KeyboardEvent): void => {
    if (event.key !== ' ') {
      return
    }
    if (event.target instanceof HTMLButtonElement && spacePressedOn !== event.target) {
      event.preventDefault()
    }
    spacePressedOn = null
  }
  card.addEventListener('pointerdown', onPointerDown)
  card.addEventListener('keydown', onKeyDown, true)
  card.addEventListener('keyup', onKeyUp, true)
  return () => {
    card.removeEventListener('pointerdown', onPointerDown)
    card.removeEventListener('keydown', onKeyDown, true)
    card.removeEventListener('keyup', onKeyUp, true)
  }
}

/** Claim focus during commit when replacing the composer/card content; preserve other surfaces and controls already inside the card. */
export function useNativeChatPromptCardFocus(
  cardRef: RefObject<HTMLElement | null>,
  shouldFocus: boolean,
  step?: number
): void {
  const previousStepRef = useRef(step)
  // Before the focus effect below, so the guard is in place when focus lands on a button.
  useLayoutEffect(() => {
    const card = cardRef.current
    return card ? guardPromptCardKeys(card) : undefined
  }, [cardRef])
  useLayoutEffect(() => {
    const stepChanged = previousStepRef.current !== step
    previousStepRef.current = step
    const card = cardRef.current
    const active = document.activeElement
    // Arriving cards must not steal keys from a field still in use, find or queued-message edits.
    if (
      card &&
      shouldFocus &&
      isInNativeChatPaneOf(card, active) &&
      (card.contains(active)
        ? active === card || stepChanged
        : !shouldPreserveEditableFocus(active)) &&
      !active?.closest('[data-native-chat-find-bar], [data-queued-message-editor]')
    ) {
      const focus = stepChanged ? focusPromptCardStep : focusPromptCard
      focus(card)
    }
  }, [cardRef, shouldFocus, step])
}
