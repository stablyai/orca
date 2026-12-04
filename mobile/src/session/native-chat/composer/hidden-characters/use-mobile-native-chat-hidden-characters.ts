import { useCallback, useEffect, useRef, useState } from 'react'
import {
  mergeHiddenCharacterRemovals,
  stripHiddenCharactersFromEdit,
  stripHiddenPromptCharacters,
  type HiddenCharacterRemoval
} from '../../../../../../src/shared/text/prompt-hidden-characters'

export type MobileNativeChatHiddenCharacters = ReturnType<
  typeof useMobileNativeChatHiddenCharacters
>

/** What hidden characters left text added to this draft, until dismissed or the draft (text and
 *  attachments) empties, and the strips that report into it. */
export function useMobileNativeChatHiddenCharacters(
  scopeKey: string | null | undefined,
  draft: string,
  attachedCount = 0
) {
  const holdsContent = draft !== '' || attachedCount > 0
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
  // A draft that held something and is now empty was sent or cleared.
  const held = useRef(false)
  useEffect(() => {
    if (holdsContent) {
      held.current = true
    } else if (held.current) {
      held.current = false
      setState(null)
    }
  }, [holdsContent])
  /** `after` without hidden characters in what the edit from `before` put in. */
  const stripEdit = (before: string, after: string): string => {
    const { text, removed } = stripHiddenCharactersFromEdit(before, after)
    report(removed)
    return text
  }
  /** A long paste the web build attaches as a file, stripped the same way. */
  const stripping = (attach: ((text: string) => void) | undefined) =>
    attach &&
    ((pasted: string): void => {
      const { text, removed } = stripHiddenPromptCharacters(pasted)
      report(removed)
      // Nothing left to send once the hidden characters are gone.
      if (text !== '') {
        attach(text)
      }
    })
  return { removal, report, dismiss, stripEdit, stripping }
}
