import type { ComposerGroups } from '../composer-groups'
import { useCallback } from 'react'

export function useMultipleCreateReset(
  groups: Pick<ComposerGroups, 'sourceContextState' | 'asyncComposerState' | 'issueSourceActions'>
) {
  const { setAgentPrompt, setAttachmentPaths, setName, setNote } = groups.sourceContextState
  const { lastAutoNameRef, nameInputRef, setCreateError } = groups.asyncComposerState
  const { handleClearSmartNameSelection } = groups.issueSourceActions
  const resetForNextCreate = useCallback(() => {
    // Clear the checkout source too, so a PR's resolved SHA cannot become the next selection.
    handleClearSmartNameSelection()
    setName('')
    lastAutoNameRef.current = ''
    setAgentPrompt('')
    setNote('')
    setAttachmentPaths([])
    setCreateError(null)
    requestAnimationFrame(() => nameInputRef.current?.focus())
  }, [
    handleClearSmartNameSelection,
    lastAutoNameRef,
    nameInputRef,
    setAgentPrompt,
    setAttachmentPaths,
    setCreateError,
    setName,
    setNote
  ])

  return {
    resetForNextCreate
  }
}
