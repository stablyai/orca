import { useState } from 'react'
import {
  mergeHiddenCharacterRemovals,
  stripHiddenCharactersFromEdit,
  stripHiddenPromptCharacters,
  textAround,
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
  const report = (removed: HiddenCharacterRemoval | null): void => {
    if (removed) {
      setState((previous) => ({
        scopeKey,
        removal: mergeHiddenCharacterRemovals(
          previous && previous.scopeKey === scopeKey ? previous.removal : null,
          removed
        )!
      }))
    }
  }
  // A draft that held something and is now empty was sent or cleared.
  const [heldContent, setHeldContent] = useState(holdsContent)
  if (heldContent !== holdsContent) {
    setHeldContent(holdsContent)
    if (!holdsContent) {
      setState(null)
    }
  }
  /** `after` without hidden characters in what the edit from `before` put in. */
  const stripEdit = (before: string, after: string): string => {
    const { text, removed } = stripHiddenCharactersFromEdit(before, after)
    report(removed)
    return text
  }
  /** A long paste the web build attaches as a file, stripped the same way. The text becomes an
   *  attachment, so only the draft's own script says whether a direction mark still means anything. */
  const stripping = (attach: ((text: string) => void) | undefined) =>
    attach &&
    ((pasted: string): void => {
      const { text, removed } = stripHiddenPromptCharacters(
        pasted,
        textAround(draft, draft.length, draft.length)
      )
      report(removed)
      // Nothing left to send once the hidden characters are gone.
      if (text !== '') {
        attach(text)
      }
    })
  return { removal, dismiss: () => setState(null), stripEdit, stripping }
}
