import { useEffect, useEffectEvent, type RefObject } from 'react'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { endInterruptedMessage } from '@/lib/text-input/focus/native-chat-prompt-card-draft-handoff'
import { isInNativeChatPaneOf } from '@/lib/text-input/focus/use-native-chat-prompt-card-focus'

/** Keep question shortcuts scoped to its pane, including when a replaced row drops focus. */
export function useNativeChatQuestionKeys(
  cardRef: RefObject<HTMLElement | null>,
  /** `card`: only keys pressed inside the card, while the message box below keeps the others. */
  scope: 'pane' | 'card' | 'none',
  optionCount: number,
  onPick: (optionIndex: number, event: KeyboardEvent) => void,
  onStep: (delta: 1 | -1) => boolean
): void {
  const onKeyDown = useEffectEvent((event: KeyboardEvent): void => {
    const target = event.target instanceof Element ? event.target : null
    const card = cardRef.current
    const isNumberKey = /^[1-9]$/.test(event.key)
    const isArrow = event.key === 'ArrowDown' || event.key === 'ArrowUp'
    const field = card?.querySelector<HTMLTextAreaElement>('[data-native-chat-answer-field]')
    const inField = field != null && target === field
    if (
      event.defaultPrevented ||
      (isEditableTarget(target) && !(inField && isArrow)) ||
      target?.closest('[data-native-chat-find-bar], [data-queued-message-editor]') ||
      !isInNativeChatPaneOf(card, target) ||
      // A card under an open subagent sheet is out of reach; its digits must not answer it.
      card?.closest('[inert]') ||
      ((!isNumberKey || scope === 'card') && !card?.contains(target))
    ) {
      return
    }
    const rows = Array.from(
      card?.querySelectorAll<HTMLButtonElement>('[data-native-chat-question-option]') ?? []
    )
    const focusedIndex = rows.findIndex((row) => row.contains(target))
    if (
      event.repeat ||
      isImeOwnedKeyboardEvent(event) ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      (event.shiftKey && !isNumberKey)
    ) {
      return
    }
    if (isNumberKey) {
      const optionIndex = Number(event.key) - 1
      if (optionIndex >= optionCount) {
        return
      }
      event.preventDefault()
      onPick(optionIndex, event)
    } else if (isArrow) {
      const up = event.key === 'ArrowUp'
      if (
        rows.length === 0 ||
        (inField &&
          (field.selectionStart !== field.selectionEnd ||
            field.selectionStart !== (up ? 0 : field.value.length)))
      ) {
        return
      }
      const stops: HTMLElement[] = field ? [...rows, field] : rows
      const current = inField ? stops.length - 1 : focusedIndex
      const nextIndex =
        current === -1
          ? up
            ? stops.length - 1
            : 0
          : (current + (up ? -1 : 1) + stops.length) % stops.length
      event.preventDefault()
      const next = stops[nextIndex]
      next?.focus()
      if (field && next === field) {
        field.setSelectionRange(field.value.length, field.value.length)
      }
    } else if (
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
      // The card itself holds focus as it opens, so ←/→ step from there too.
      (focusedIndex !== -1 || target === card) &&
      onStep(event.key === 'ArrowRight' ? 1 : -1)
    ) {
      event.preventDefault()
      endInterruptedMessage(card)
    }
  })
  useEffect(() => {
    if (scope === 'none') {
      return
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [scope])
}
