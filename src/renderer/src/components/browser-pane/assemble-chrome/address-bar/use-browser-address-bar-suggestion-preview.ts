import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import {
  browserAddressBarSuggestionValue,
  type BrowserAddressBarSuggestion
} from './browser-address-bar-suggestions'

/** Arrowing through the dropdown fills the bar with the row while remembering what was typed. */
export function useBrowserAddressBarSuggestionPreview({
  prePreviewValueRef,
  previewedValueRef,
  autocompleteQuery,
  suggestions,
  setSelectedValueOverride,
  onChange,
  clearInline,
  showInline
}: {
  prePreviewValueRef: MutableRefObject<string | null>
  /** Identity of the arrowed-to row that fills the bar. */
  previewedValueRef: MutableRefObject<string | null>
  autocompleteQuery: string
  suggestions: BrowserAddressBarSuggestion[]
  setSelectedValueOverride: Dispatch<SetStateAction<string | null>>
  onChange: (value: string) => void
  clearInline: () => void
  showInline: (typed: string, text: string) => void
}): {
  clearSuggestionPreview: () => void
  selectSuggestionAtIndex: (index: number) => void
  restoreTypedQuery: () => void
} {
  const clearSuggestionPreview = useCallback((): void => {
    prePreviewValueRef.current = null
    previewedValueRef.current = null
    setSelectedValueOverride(null)
    clearInline()
  }, [clearInline, prePreviewValueRef, previewedValueRef, setSelectedValueOverride])

  const previewSuggestion = useCallback(
    (suggestion: BrowserAddressBarSuggestion): void => {
      if (prePreviewValueRef.current === null) {
        prePreviewValueRef.current = autocompleteQuery
      }
      const previewedValue = browserAddressBarSuggestionValue(suggestion)
      previewedValueRef.current = previewedValue
      setSelectedValueOverride(previewedValue)
      onChange(suggestion.url)
    },
    [autocompleteQuery, onChange, prePreviewValueRef, previewedValueRef, setSelectedValueOverride]
  )

  const selectSuggestionAtIndex = useCallback(
    (index: number): void => {
      const suggestion = suggestions[index]
      if (!suggestion) {
        return
      }
      previewedValueRef.current = null
      if (suggestion.isSearch) {
        // Keep the typed query for search rows; Enter must not substitute the search URL into the bar.
        prePreviewValueRef.current = null
        clearInline()
        setSelectedValueOverride(suggestion.url)
        onChange(autocompleteQuery)
        return
      }
      if (suggestion.inlineText !== undefined) {
        // Restore the selected completion tail while retaining the typed query for Escape.
        setSelectedValueOverride(suggestion.url)
        showInline(autocompleteQuery, suggestion.inlineText)
        onChange(suggestion.inlineText)
        return
      }
      previewSuggestion(suggestion)
    },
    [
      autocompleteQuery,
      clearInline,
      onChange,
      prePreviewValueRef,
      previewedValueRef,
      previewSuggestion,
      setSelectedValueOverride,
      showInline,
      suggestions
    ]
  )

  const restoreTypedQuery = useCallback((): void => {
    const typed = prePreviewValueRef.current
    if (typed === null) {
      return
    }
    prePreviewValueRef.current = null
    previewedValueRef.current = null
    setSelectedValueOverride(null)
    clearInline()
    onChange(typed)
  }, [clearInline, onChange, prePreviewValueRef, previewedValueRef, setSelectedValueOverride])

  return { clearSuggestionPreview, selectSuggestionAtIndex, restoreTypedQuery }
}
