import type { KeyboardEvent } from 'react'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { isCommandInputCaretKey } from '@/lib/keyboard/command-input-caret-keys'
import { isSourcePanelOpen } from './source-panel'
import type { SmartWorkspaceNameFieldController } from './use-smart-workspace-name-field-controller'

export function handleSmartWorkspaceNameKeyDown(
  event: KeyboardEvent<HTMLInputElement>,
  controller: SmartWorkspaceNameFieldController
): void {
  const { key, shiftKey } = event
  const { emojiMenuOpen, emojiSuggestions, selectedEmojiSuggestion, open, resultsRetryRef } =
    controller
  controller.nameInputFocusRing.onKeyDown()
  // cmdk would otherwise take Home/End for list jumps.
  if (isCommandInputCaretKey(event)) {
    event.stopPropagation()
  }
  if (key === 'Tab' && shiftKey) {
    const activeTrigger = controller.tabsListRef.current?.querySelector<HTMLElement>(
      `[data-smart-name-mode="${controller.mode}"]`
    )
    if (activeTrigger) {
      event.preventDefault()
      activeTrigger.focus()
    }
    return
  }
  if (key === 'Escape' && (emojiMenuOpen || open)) {
    event.stopPropagation()
    if (emojiMenuOpen) {
      controller.setEmojiCursor(null)
    } else {
      controller.setOpen(false)
    }
    return
  }
  if (emojiMenuOpen && (key === 'ArrowDown' || key === 'ArrowUp')) {
    event.preventDefault()
    event.stopPropagation()
    const selectedIndex = emojiSuggestions.findIndex(
      (suggestion) => `emoji:${suggestion.shortcode}` === controller.resolvedEmojiCommandValue
    )
    const direction = key === 'ArrowDown' ? 1 : -1
    const nextIndex =
      (selectedIndex + direction + emojiSuggestions.length) % emojiSuggestions.length
    controller.setEmojiCommandValue(`emoji:${emojiSuggestions[nextIndex].shortcode}`)
    return
  }
  // Committing an IME candidate must not select a row or move focus.
  const enter = key === 'Enter' && !event.metaKey && !event.ctrlKey && !shiftKey
  if (enter && isImeCompositionKeyDown(event)) {
    return
  }
  if ((enter || key === 'Tab') && emojiMenuOpen && selectedEmojiSuggestion) {
    event.preventDefault()
    event.stopPropagation()
    controller.handleEmojiSelect(selectedEmojiSuggestion)
    return
  }
  if (key === 'Tab' && open && resultsRetryRef.current) {
    event.preventDefault()
    resultsRetryRef.current.focus()
    return
  }
  if (!enter) {
    return
  }
  if (controller.unresolvedLinearUrlIntent || controller.blockingTaskUrlResolution) {
    event.preventDefault()
    return
  }
  const row =
    open && controller.rows.find((entry) => entry.value === controller.resolvedCommandValue)
  if (row) {
    event.preventDefault()
    event.stopPropagation()
    // Search can finish before the list commits. Never accept an unseen result.
    if (controller.resultsListRef.current) {
      controller.handleSelect(row)
    } else if (resultsRetryRef.current) {
      resultsRetryRef.current.focus()
    } else {
      controller.showResultsLoadingRef.current?.()
    }
    return
  }
  if (controller.mode === 'jira' || controller.jiraSource.intent) {
    event.preventDefault()
    return
  }
  // A search with nothing to pick stays open.
  if (isSourcePanelOpen(controller)) {
    event.preventDefault()
    return
  }
  controller.onPlainEnter?.()
}
