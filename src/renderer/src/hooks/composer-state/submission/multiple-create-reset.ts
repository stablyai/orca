import type { ComposerGroups } from '../composer-groups'
import { useCallback } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'

export function useMultipleCreateReset(
  groups: Pick<ComposerGroups, 'sourceContextState' | 'asyncComposerState' | 'issueSourceActions'>
) {
  const { agentPrompt, name, note, setAgentPrompt, setName, setNote, setTagDraft } =
    groups.sourceContextState
  const { lastAutoNameRef, lastAutoNoteRef, nameInputRef, setCreateError } =
    groups.asyncComposerState
  const { handleClearSmartNameSelection } = groups.issueSourceActions
  const readFields = useLatestHandler(() => ({ agentPrompt, name, note }))
  // The submit holds the callback of its own render, so these are the texts it sent.
  const resetForNextCreate = useCallback(() => {
    const now = readFields()
    const nameIsNext = now.name !== name && now.name !== lastAutoNameRef.current
    const promptIsNext = now.agentPrompt !== agentPrompt
    const noteIsNext = now.note !== note && now.note !== lastAutoNoteRef.current
    // Clear the checkout source too, so a PR's resolved SHA cannot become the next selection.
    handleClearSmartNameSelection()
    if (!nameIsNext) {
      setName('')
    }
    if (!promptIsNext) {
      setAgentPrompt('')
    }
    lastAutoNameRef.current = ''
    if (!noteIsNext) {
      setNote('')
    }
    // Why keep tags: a batch of workspaces for one task usually shares them.
    setTagDraft('')
    setCreateError(null)
    if (!nameIsNext && !promptIsNext && !noteIsNext) {
      requestAnimationFrame(() => nameInputRef.current?.focus())
    }
  }, [
    agentPrompt,
    handleClearSmartNameSelection,
    lastAutoNameRef,
    lastAutoNoteRef,
    name,
    nameInputRef,
    note,
    readFields,
    setCreateError,
    setName,
    setAgentPrompt,
    setNote,
    setTagDraft
  ])

  return {
    resetForNextCreate
  }
}
