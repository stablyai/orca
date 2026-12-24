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
  return active !== null && active !== document.body && active !== inputRef.current ? active : null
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
    const selectWhenComplete = (): void => {
      const otherFocus = getFocusBesidesInput(localInputRef)
      const leftField = otherFocus !== null && !fieldRef.current?.contains(otherFocus)
      if (autoSelectedValueRef.current !== null || (completedValue !== trimmed && !leftField)) {
        return
      }
      autoSelectedValueRef.current = trimmed
      focusToKeepOnAutoSelectRef.current = otherFocus
      handleSelect(row, { automatic: true })
    }
    selectWhenComplete()
    document.addEventListener('focusin', selectWhenComplete)
    return () => document.removeEventListener('focusin', selectWhenComplete)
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
