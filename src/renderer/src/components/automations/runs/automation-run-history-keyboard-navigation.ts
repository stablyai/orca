import type { AutomationRun } from '#shared/automations/history/automation-run'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

export type AutomationRunHistoryArrowKey = 'ArrowUp' | 'ArrowDown'

export function isAutomationRunHistoryArrowKey(key: string): key is AutomationRunHistoryArrowKey {
  return key === 'ArrowUp' || key === 'ArrowDown'
}

export function shouldHandleAutomationRunHistoryKey(event: {
  key: string
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  defaultPrevented?: boolean
  isComposing?: boolean
  keyCode?: number
  nativeEvent?: { isComposing?: boolean; keyCode?: number }
  target?: EventTarget | null
}): boolean {
  if (
    // Another handler (e.g. the app rail) already used this key.
    event.defaultPrevented ||
    (!isAutomationRunHistoryArrowKey(event.key) && event.key !== 'Enter') ||
    // The window listener receives native events, which carry no nativeEvent wrapper.
    isImeOwnedKeyboardEvent(event) ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return false
  }

  const target = event.target
  if (target instanceof HTMLElement) {
    if (
      target.isContentEditable ||
      target.matches(
        'input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]'
      )
    ) {
      return false
    }
    if (target.closest('[role="dialog"], [role="menu"], [role="listbox"]')) {
      return false
    }
    // Enter belongs to the focused control; a focused run row is a button that opens itself on click.
    if (
      event.key === 'Enter' &&
      target.closest(
        'button, a[href], summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"]'
      )
    ) {
      return false
    }
  }

  return true
}

/** The run row holding focus; other run tables reuse the attribute, so only rows inside `container` count. */
export function getFocusedAutomationRunId(
  target: EventTarget | null,
  container: HTMLElement | null
): string | null {
  if (!(target instanceof Element) || !container?.contains(target)) {
    return null
  }
  const row = target.closest<HTMLElement>('[data-automation-run-id]')
  return row?.dataset.automationRunId ?? null
}

export function getAutomationRunHistoryArrowTarget(args: {
  runs: readonly AutomationRun[]
  selectedRunId: string | null
  key: AutomationRunHistoryArrowKey
}): AutomationRun | null {
  const { runs, selectedRunId, key } = args
  if (runs.length === 0) {
    return null
  }
  const currentIndex = selectedRunId ? runs.findIndex((run) => run.id === selectedRunId) : 0
  if (currentIndex < 0) {
    return runs[key === 'ArrowDown' ? 0 : runs.length - 1] ?? null
  }
  const nextIndex = key === 'ArrowDown' ? currentIndex + 1 : currentIndex - 1
  if (nextIndex < 0 || nextIndex >= runs.length) {
    return runs[currentIndex] ?? null
  }
  return runs[nextIndex] ?? null
}
