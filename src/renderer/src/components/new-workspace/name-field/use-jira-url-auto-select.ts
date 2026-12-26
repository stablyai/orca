import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { useWorkItemSourceSearch } from '../source-search/use-work-item-source-search'
import type { useSmartWorkspaceFieldFocusControls } from './use-smart-workspace-field-focus-controls'
import type { useSmartWorkspaceNameFieldActions } from './use-smart-workspace-name-field-actions'

/** Tracks the value the user is finished entering: anything typed key by key may still be a prefix. */
export function useCompletedNameValue(value: string, onValueChange: (value: string) => void) {
  const [completedValue, setCompletedValue] = useState<string | null>(value.trim())
  const handleInputValueChange = useCallback(
    (next: string, pasted = false): void => {
      // Filling an empty field in one change (paste, drop, dictation) is complete too.
      setCompletedValue(pasted || !value.trim() ? next.trim() : null)
      onValueChange(next)
    },
    [onValueChange, value]
  )
  const completeCurrentValue = useCallback((): void => setCompletedValue(value.trim()), [value])
  return { completedValue, handleInputValueChange, completeCurrentValue }
}

function getFocusBesidesInput(inputRef: RefObject<HTMLInputElement | null>): Element | null {
  const active = document.activeElement
  if (active === null || active === document.body || active === inputRef.current) {
    return null
  }
  // Why: pressing a result row focuses its portaled list first; the click must still count as the user's pick.
  return active.closest('[data-workspace-source-suggestions]') ? null : active
}

/** Links a resolved Jira URL once it is complete, or once focus leaves the name field. */
export function useJiraUrlAutoSelect({
  value,
  completedValue,
  search: { jiraSource, rows },
  focus: { fieldRef, focusToKeepOnAutoSelectRef, localInputRef },
  handleSelect
}: {
  value: string
  completedValue: string | null
  search: Pick<ReturnType<typeof useWorkItemSourceSearch>, 'jiraSource' | 'rows'>
  focus: Pick<
    ReturnType<typeof useSmartWorkspaceFieldFocusControls>,
    'fieldRef' | 'focusToKeepOnAutoSelectRef' | 'localInputRef'
  >
  handleSelect: ReturnType<typeof useSmartWorkspaceNameFieldActions>['handleSelect']
}): void {
  const autoSelectedValueRef = useRef<string | null>(null)
  const { boundSourceContext } = jiraSource
  useEffect(() => {
    const trimmed = value.trim()
    if (autoSelectedValueRef.current !== trimmed) {
      autoSelectedValueRef.current = null
    }
    const row = rows[0]
    // Why: a settled URL lookup leaves only the resolved issue row; removing that pick with the same URL still in the field must stick.
    if (!boundSourceContext || row?.kind !== 'jira' || autoSelectedValueRef.current !== null) {
      return
    }
    let pressed = false
    let releaseTimer: ReturnType<typeof setTimeout> | undefined
    const selectWhenComplete = (): void => {
      if (pressed) {
        return
      }
      const otherFocus = getFocusBesidesInput(localInputRef)
      const leftField = otherFocus !== null && !fieldRef.current?.contains(otherFocus)
      if (autoSelectedValueRef.current !== null || (completedValue !== trimmed && !leftField)) {
        return
      }
      autoSelectedValueRef.current = trimmed
      focusToKeepOnAutoSelectRef.current = otherFocus
      handleSelect(row, { automatic: true })
    }
    const handlePress = (): void => {
      clearTimeout(releaseTimer)
      pressed = true
    }
    // Why: linking changes the dialog's height, so mid-press it would move the pressed control and lose the click.
    const handleRelease = (): void => {
      clearTimeout(releaseTimer)
      releaseTimer = setTimeout(() => {
        pressed = false
        selectWhenComplete()
      })
    }
    selectWhenComplete()
    const listeners = new AbortController()
    const { signal } = listeners
    document.addEventListener('focusin', selectWhenComplete, { signal })
    document.addEventListener('pointerdown', handlePress, { capture: true, signal })
    document.addEventListener('pointerup', handleRelease, { capture: true, signal })
    document.addEventListener('pointercancel', handleRelease, { capture: true, signal })
    return () => {
      listeners.abort()
      clearTimeout(releaseTimer)
    }
  }, [
    boundSourceContext,
    completedValue,
    fieldRef,
    focusToKeepOnAutoSelectRef,
    handleSelect,
    localInputRef,
    rows,
    value
  ])
}
