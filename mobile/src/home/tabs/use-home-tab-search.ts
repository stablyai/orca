import { useCallback, useEffect, useState } from 'react'

// The field answers every keystroke; the list filters once typing pauses.
const SEARCH_DEBOUNCE_MS = 250

/** A Home tab's search field, and the text its list filters by. */
export function useHomeTabSearch() {
  const [query, setQuery] = useState('')
  const [settledQuery, setSettledQuery] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setSettledQuery(query), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [query])
  // Clearing the field restores the list at once; only typing waits.
  const filterQuery = query.trim() ? settledQuery : ''
  const onQueryChange = useCallback((next: string) => {
    setQuery(next)
    if (!next.trim()) {
      setSettledQuery('')
    }
  }, [])
  return { query, filterQuery, onQueryChange }
}
