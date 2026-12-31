import type { ComposerGroups } from '../composer-groups'
import { useCallback, useRef } from 'react'
import { flushSync } from 'react-dom'
import { useLatestHandler } from '@/lib/use-latest-handler'

/** What a running create took out of the form, with the marks of what had filled it in. */
type SentTexts = {
  name: string
  note: string
  agentPrompt: string
  autoName: string
  autoNote: string
  branchAutoName: string
}

export function useMultipleCreateReset(
  groups: Pick<ComposerGroups, 'sourceContextState' | 'asyncComposerState' | 'issueSourceActions'>
) {
  const { agentPrompt, name, note, setAgentPrompt, setName, setNote } = groups.sourceContextState
  const {
    branchAutoNameRef,
    createMultiple,
    lastAutoNameRef,
    lastAutoNoteRef,
    nameInputRef,
    setCreateError
  } = groups.asyncComposerState
  const { handleClearSmartNameSelection } = groups.issueSourceActions
  const readFields = useLatestHandler(() => ({ agentPrompt, name, note }))
  const sentTextsRef = useRef<SentTexts | null>(null)

  /** With "Create more", whatever is typed after Create belongs to the next workspace. */
  const takeSentTexts = useCallback((): void => {
    if (!createMultiple) {
      return
    }
    sentTextsRef.current = {
      agentPrompt,
      name,
      note,
      autoName: lastAutoNameRef.current,
      autoNote: lastAutoNoteRef.current,
      branchAutoName: branchAutoNameRef.current
    }
    lastAutoNameRef.current = ''
    lastAutoNoteRef.current = ''
    // At once, so the next key finds the fields empty.
    flushSync(() => {
      setName('')
      setNote('')
      setAgentPrompt('')
    })
  }, [
    agentPrompt,
    branchAutoNameRef,
    createMultiple,
    lastAutoNameRef,
    lastAutoNoteRef,
    name,
    note,
    setAgentPrompt,
    setName,
    setNote
  ])

  /** Without a create, gives back what nothing was typed over; false when the name is the next one's. */
  const returnSentTexts = useCallback((): boolean => {
    const sent = sentTextsRef.current
    if (!sent) {
      return true
    }
    sentTextsRef.current = null
    const now = readFields()
    if (!now.name) {
      setName(sent.name)
      lastAutoNameRef.current = sent.autoName
    }
    if (!now.note) {
      setNote(sent.note)
      lastAutoNoteRef.current = sent.autoNote
    }
    if (!now.agentPrompt) {
      setAgentPrompt(sent.agentPrompt)
    }
    return !now.name
  }, [lastAutoNameRef, lastAutoNoteRef, readFields, setAgentPrompt, setName, setNote])

  const resetForNextCreate = useCallback(() => {
    sentTextsRef.current = null
    const focused = document.activeElement
    flushSync(() => {
      // Clear the checkout source too, so a PR's resolved SHA cannot become the next selection.
      handleClearSmartNameSelection()
      setCreateError(null)
    })
    const next = readFields()
    // The Name row goes away with its source, even while someone types in it.
    if (!(next.name || next.note || next.agentPrompt) || !focused?.isConnected) {
      nameInputRef.current?.focus()
    }
  }, [handleClearSmartNameSelection, nameInputRef, readFields, setCreateError])

  return {
    sentTextsRef,
    takeSentTexts,
    returnSentTexts,
    resetForNextCreate
  }
}
