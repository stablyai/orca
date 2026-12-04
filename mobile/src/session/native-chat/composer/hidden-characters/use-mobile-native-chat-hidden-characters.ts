import { useCallback, useEffect, useRef, useState } from 'react'
import {
  mergeHiddenCharacterRemovals,
  stripHiddenCharactersFromEdit,
  stripHiddenPromptCharacters,
  type HiddenCharacterRemoval
} from '../../../../../../src/shared/text/prompt-hidden-characters'

/**
 * Draft changes with hidden characters stripped from what they put in, and what went, until dismissed
 * or the draft empties. Phones have no paste event, so any change that adds more than one character
 * (a paste, a quote) is read as one; a single typed character stays as typed.
 */
export function useMobileNativeChatHiddenCharacters(
  scopeKey: string | null | undefined,
  draft: string,
  onDraftChange: (text: string) => void
) {
  const [state, setState] = useState<{
    scopeKey: string | null | undefined
    removal: HiddenCharacterRemoval
  } | null>(null)
  const removal = state && state.scopeKey === scopeKey ? state.removal : null
  const report = useCallback(
    (removed: HiddenCharacterRemoval | null) => {
      if (removed) {
        setState((previous) => ({
          scopeKey,
          removal: mergeHiddenCharacterRemovals(
            previous && previous.scopeKey === scopeKey ? previous.removal : null,
            removed
          )!
        }))
      }
    },
    [scopeKey]
  )
  const dismiss = useCallback(() => setState(null), [])
  // A draft that held text and is now empty was sent or cleared.
  const heldText = useRef(false)
  useEffect(() => {
    if (draft !== '') {
      heldText.current = true
    } else if (heldText.current) {
      heldText.current = false
      setState(null)
    }
  }, [draft])
  const changeText = (next: string): void => {
    const { text, removed } = stripHiddenCharactersFromEdit(draft, next)
    report(removed)
    onDraftChange(text)
  }
  /** A long paste the web build attaches as a file, stripped the same way. */
  const stripping = (attach: ((text: string) => void) | undefined) =>
    attach &&
    ((pasted: string): void => {
      const { text, removed } = stripHiddenPromptCharacters(pasted)
      report(removed)
      attach(text)
    })
  return { removal, dismiss, changeText, stripping }
}
