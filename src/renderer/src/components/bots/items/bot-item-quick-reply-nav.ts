import { useEffect, useEffectEvent } from 'react'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { BotItemQuickReply } from '../../../../../shared/bots/bot-item-ask'

export function stepQuickReplyOptionFocus({
  event,
  isMac,
  optionButtons,
  otherField
}: {
  event: KeyboardEvent
  isMac: boolean
  optionButtons: readonly (HTMLButtonElement | null)[]
  otherField: HTMLTextAreaElement | null
}): boolean {
  const isArrow = event.key === 'ArrowUp' || event.key === 'ArrowDown'
  const isModOnly =
    !event.altKey &&
    !event.shiftKey &&
    (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  if (!isArrow || !isModOnly || optionButtons.length === 0) {
    return false
  }
  if (isEditableTarget(event.target) && event.target !== otherField) {
    return false
  }
  const direction = event.key === 'ArrowDown' ? 1 : -1
  if (event.target === otherField && otherField) {
    // On macOS, let native Cmd+Up/Down jump to start/end of non-empty text before stepping out.
    if (isMac && otherField.value.length > 0) {
      const atBoundary =
        direction < 0
          ? otherField.selectionStart === 0 && otherField.selectionEnd === 0
          : otherField.selectionStart === otherField.value.length &&
            otherField.selectionEnd === otherField.value.length
      if (!atBoundary) {
        return false
      }
    }
  }
  event.preventDefault()
  const totalStops = optionButtons.length + 1
  const active = document.activeElement
  let currentIndex = -1
  if (active === otherField) {
    currentIndex = optionButtons.length
  } else if (active instanceof HTMLButtonElement) {
    currentIndex = optionButtons.indexOf(active)
  }
  const nextIndex =
    currentIndex === -1
      ? direction > 0
        ? 0
        : totalStops - 1
      : (currentIndex + direction + totalStops) % totalStops
  if (nextIndex === optionButtons.length && otherField) {
    otherField.focus({ preventScroll: true })
    const end = otherField.value.length
    otherField.setSelectionRange(end, end)
    otherField.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  } else {
    const target = optionButtons[nextIndex]
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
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
  onAnswerInBox,
  onStepped
}: {
  rows: React.RefObject<HTMLDivElement | null>
  optionButtons: React.RefObject<(HTMLButtonElement | null)[]>
  field: React.RefObject<HTMLTextAreaElement | null>
  isMac: boolean
  replies: readonly BotItemQuickReply[]
  onPick: (reply: BotItemQuickReply) => void
  onAnswerInBox: (words: string) => void
  onStepped: () => void
}): void {
  const onPaneKey = useEffectEvent((event: KeyboardEvent): void => {
    const node = rows.current
    if (
      !node ||
      event.defaultPrevented ||
      isImeOwnedKeyboardEvent(event) ||
      // Offline, the pane's fieldset disables every control here.
      node.closest('fieldset')?.disabled ||
      node.closest('[inert]')
    ) {
      return
    }
    if (
      stepQuickReplyOptionFocus({
        event,
        isMac,
        optionButtons: optionButtons.current,
        otherField: field.current
      })
    ) {
      onStepped()
      return
    }
    if (
      event.repeat ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      isEditableTarget(event.target) ||
      !/^[1-9]$/.test(event.key)
    ) {
      return
    }
    const index = Number(event.key) - 1
    if (index < replies.length) {
      event.preventDefault()
      onPick(replies[index]!)
    } else if (index === replies.length) {
      // Prevented, or the digit lands in the field it just focused.
      event.preventDefault()
      if (replies.length === 0) {
        onAnswerInBox('')
      } else {
        field.current?.focus()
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
