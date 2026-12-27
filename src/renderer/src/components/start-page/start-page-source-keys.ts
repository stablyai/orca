import type { KeyboardEvent } from 'react'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

/** A # that starts a word in the task, as @ does for files. */
export function isSourceTrigger(event: KeyboardEvent<HTMLElement>): boolean {
  // Windows reports AltGr, which types # on French or Spanish keyboards, as Ctrl+Alt.
  const isChord = event.metaKey || (event.ctrlKey && !event.getModifierState('AltGraph'))
  if (event.key !== '#' || isChord || isImeOwnedKeyboardEvent(event)) {
    return false
  }
  const selection = document.getSelection()
  const editor =
    event.target instanceof Element && event.target.closest('[data-native-chat-prompt-editor]')
  if (!editor || !selection?.isCollapsed || !selection.anchorNode) {
    return false
  }
  const { anchorNode, anchorOffset } = selection
  const line =
    (anchorNode instanceof Element ? anchorNode : anchorNode.parentElement)?.closest('p') ?? editor
  const before = document.createRange()
  before.selectNodeContents(line)
  before.setEnd(anchorNode, anchorOffset)
  return /(?:^|\s)$/.test(before.toString())
}

/** What an open search gives back to the task, or null for a key that is the search's own. */
export function cancelledSourceText(event: KeyboardEvent<HTMLElement>): string | null {
  const { key, target } = event
  if (
    !(target instanceof HTMLInputElement) ||
    !target.matches('[data-workspace-name-input]') ||
    isImeOwnedKeyboardEvent(event)
  ) {
    return null
  }
  if (key === 'Escape') {
    return `#${target.value}`
  }
  if (key === 'Backspace' && target.value === '') {
    return ''
  }
  // "# Heading" and "fix #12 and" are text.
  return key === ' ' && /^\d*$/.test(target.value) ? `#${target.value} ` : null
}
