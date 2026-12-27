import { useCallback, useLayoutEffect, useRef, useState } from 'react'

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
  const [scoped, setScoped] = useState<{
    scope: string
    caret: number | null
    suggestion: number
  }>({ scope: scopeKey, caret: null, suggestion: 0 })
  const draftLengthRef = useRef(draftLength)
  useLayoutEffect(() => {
    draftLengthRef.current = draftLength
  }, [draftLength])
  const caret = scoped.scope === scopeKey && scoped.caret !== null ? scoped.caret : draftLength
  const activeSuggestion = scoped.scope === scopeKey ? scoped.suggestion : 0
  const setCaret = useCallback(
    (next: number | ((previous: number) => number)) =>
      setScoped((prev) => {
        const sameScope = prev.scope === scopeKey
        const previousCaret = sameScope && prev.caret !== null ? prev.caret : draftLengthRef.current
        const nextCaret = typeof next === 'function' ? next(previousCaret) : next
        if (sameScope && prev.caret === nextCaret) {
          return prev
        }
        return {
          scope: scopeKey,
          caret: nextCaret,
          suggestion: sameScope ? prev.suggestion : 0
        }
      }),
    [scopeKey]
  )
  const setActiveSuggestion = useCallback(
    (next: number | ((previous: number) => number)) =>
      setScoped((prev) => {
        const sameScope = prev.scope === scopeKey
        const suggestion = typeof next === 'function' ? next(sameScope ? prev.suggestion : 0) : next
        if (sameScope && prev.suggestion === suggestion) {
          return prev
        }
        return {
          scope: scopeKey,
          // Keep caret unset on scope change so suggestion highlights do not snap it to 0.
          caret: sameScope ? prev.caret : null,
          suggestion
        }
      }),
    [scopeKey]
  )
  return { caret, setCaret, activeSuggestion, setActiveSuggestion }
}
