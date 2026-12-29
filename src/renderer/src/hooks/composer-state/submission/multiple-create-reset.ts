import type { ComposerGroups } from '../composer-groups'
import { useCallback } from 'react'

export function useMultipleCreateReset(
  groups: Pick<ComposerGroups, 'sourceContextState' | 'asyncComposerState' | 'issueSourceActions'>
) {
  const { setAgentPrompt, setName, setNote } = groups.sourceContextState
  const { lastAutoNameRef, nameInputRef, setCreateError } = groups.asyncComposerState
  const { handleClearSmartNameSelection } = groups.issueSourceActions
  const resetForNextCreate = useCallback(() => {
    // Clear the checkout source too, so a PR's resolved SHA cannot become the next selection.
    handleClearSmartNameSelection()
    setName('')
    setAgentPrompt('')
    lastAutoNameRef.current = ''
    setNote('')
    setCreateError(null)
    requestAnimationFrame(() => nameInputRef.current?.focus())
  }, [
    handleClearSmartNameSelection,
    lastAutoNameRef,
    nameInputRef,
    setCreateError,
    setName,
    setAgentPrompt,
    setNote
  ])

  return {
    resetForNextCreate
  }
}
