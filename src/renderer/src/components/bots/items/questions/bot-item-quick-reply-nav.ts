import { useEffect, useEffectEvent } from 'react'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { BotItemQuickReply } from '../../../../../../shared/bots/items/bot-item-ask'
import type { NativeChatComposerInput } from '../../../native-chat/composer/editor/native-chat-composer-input'

/** Focus Other… with the caret after its words. */
export function focusBotItemOther(field: NativeChatComposerInput | null): void {
  if (field) {
    field.focus()
    field.setSelectionRange(field.value.length, field.value.length)
    field.scrollCaretIntoView?.()
  }
}

export function stepQuickReplyOptionFocus({
  event,
  isMac,
  optionButtons,
  otherField
}: {
  event: KeyboardEvent
  isMac: boolean
  optionButtons: readonly (HTMLButtonElement | null)[]
  otherField: NativeChatComposerInput | null
}): boolean {
  const isArrow = event.key === 'ArrowUp' || event.key === 'ArrowDown'
  const isModOnly =
    !event.altKey &&
    !event.shiftKey &&
    (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  if (!isArrow || !isModOnly || optionButtons.length === 0) {
    return false
  }
  const inOther = event.target instanceof Node && otherField?.contains?.(event.target) === true
  if (isEditableTarget(event.target) && !inOther) {
    return false
  }
  const direction = event.key === 'ArrowDown' ? 1 : -1
  // On macOS, let native Cmd+Up/Down jump to start/end of non-empty text before stepping out.
  if (inOther && otherField && isMac && otherField.value.length > 0) {
    const atBoundary =
      direction < 0
        ? otherField.selectionStart === 0 && otherField.selectionEnd === 0
        : otherField.selectionStart === otherField.value.length &&
          otherField.selectionEnd === otherField.value.length
    if (!atBoundary) {
      return false
    }
  }
  const stops: (HTMLButtonElement | NativeChatComposerInput)[] = []
  for (const button of optionButtons) {
    if (button && !button.disabled) {
      stops.push(button)
    }
  }
  if (otherField && !otherField.disabled) {
    stops.push(otherField)
  }
  const active = document.activeElement
  const currentIndex = stops.findIndex(
    (stop) =>
      stop === active || (!(stop instanceof HTMLButtonElement) && stop.contains?.(active) === true)
  )
  if (stops.length === 0 || (stops.length === 1 && currentIndex === 0)) {
    return false
  }
  event.preventDefault()
  const nextIndex =
    currentIndex === -1
      ? direction > 0
        ? 0
        : stops.length - 1
      : (currentIndex + direction + stops.length) % stops.length
  const target = stops[nextIndex]!
  if (!(target instanceof HTMLButtonElement)) {
    focusBotItemOther(target)
  } else {
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  return true
}

export function useQuickReplyPaneKeys({
  rows,
  optionButtons,
  field,
  isMac,
  replies,
  onPick,
  onAnswerInBox
}: {
  rows: React.RefObject<HTMLDivElement | null>
  optionButtons: React.RefObject<(HTMLButtonElement | null)[]>
  field: React.RefObject<NativeChatComposerInput | null>
  isMac: boolean
  replies: readonly BotItemQuickReply[]
  onPick: (reply: BotItemQuickReply) => void
  onAnswerInBox: (words: string) => void
}): void {
  const onPaneKey = useEffectEvent((event: KeyboardEvent): void => {
    const node = rows.current
    if (!node || event.defaultPrevented || isImeOwnedKeyboardEvent(event)) {
      return
    }
    const isNavCandidate =
      (event.key === 'ArrowUp' || event.key === 'ArrowDown') &&
      !event.altKey &&
      !event.shiftKey &&
      (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
    const isDigitCandidate =
      !event.repeat &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      /^[1-9]$/.test(event.key)
    // Reject non-shortcut keys before DOM ancestor walks so ordinary typing does zero closest() work.
    if (!isNavCandidate && !isDigitCandidate) {
      return
    }
    if (node.closest('fieldset')?.disabled || node.closest('[inert]')) {
      return
    }
    if (isNavCandidate) {
      stepQuickReplyOptionFocus({
        event,
        isMac,
        optionButtons: optionButtons.current.slice(0, replies.length),
        otherField: field.current
      })
      return
    }
    if (isEditableTarget(event.target)) {
      return
    }
    const index = Number(event.key) - 1
    if (index < replies.length) {
      if (optionButtons.current[index]?.disabled) {
        return
      }
      event.preventDefault()
      onPick(replies[index]!)
    } else if (index === replies.length) {
      // Prevented, or the digit lands in the field it just focused.
      event.preventDefault()
      if (replies.length === 0) {
        onAnswerInBox('')
      } else {
        focusBotItemOther(field.current)
      }
    }
  })

  useEffect(() => {
    const node = rows.current
    // Outside an item's pane (a demo), only keys from inside the rows count.
    const scope = node?.closest<HTMLElement>('[data-bot-item-pane]') ?? node
    if (!scope) {
      return
    }
    const listener = (event: KeyboardEvent): void => onPaneKey(event)
    scope.addEventListener('keydown', listener)
    return () => scope.removeEventListener('keydown', listener)
  }, [rows])
}
