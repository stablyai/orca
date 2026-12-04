import { useState } from 'react'

/** The search query shared by a pane's input and the rail; a pane change clears it with the input. */
export function usePaneSearchQuery(pane: string | null): [string, (query: string) => void] {
  const [query, setQuery] = useState('')
  const [queryPane, setQueryPane] = useState(pane)
  if (queryPane !== pane) {
    setQueryPane(pane)
    setQuery('')
  }
  return [query, setQuery]
}
