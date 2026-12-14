import { useCallback, useState } from 'react'

/** Keeps composer caret and active autocomplete suggestion scoped to the current draft key. */
export function useNativeChatComposerCaret(
  scopeKey: string,
  draftLength: number
): {
  caret: number
  setCaret: (next: number | ((previous: number) => number)) => void
  activeSuggestion: number
  setActiveSuggestion: (next: number | ((previous: number) => number)) => void
} {
  const [scoped, setScoped] = useState({ scope: scopeKey, caret: draftLength, suggestion: 0 })
  const caret = scoped.scope === scopeKey ? scoped.caret : draftLength
  const activeSuggestion = scoped.scope === scopeKey ? scoped.suggestion : 0
  const setCaret = useCallback(
    (next: number | ((previous: number) => number)) =>
      setScoped((prev) => ({
        scope: scopeKey,
        caret: typeof next === 'function' ? next(prev.scope === scopeKey ? prev.caret : 0) : next,
        suggestion: prev.scope === scopeKey ? prev.suggestion : 0
      })),
    [scopeKey]
  )
  const setActiveSuggestion = useCallback(
    (next: number | ((previous: number) => number)) =>
      setScoped((prev) => ({
        scope: scopeKey,
        caret: prev.scope === scopeKey ? prev.caret : draftLength,
        suggestion:
          typeof next === 'function' ? next(prev.scope === scopeKey ? prev.suggestion : 0) : next
      })),
    [scopeKey, draftLength]
  )
  return { caret, setCaret, activeSuggestion, setActiveSuggestion }
}
