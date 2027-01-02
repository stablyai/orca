import type { ComposerGroups } from './composer-groups'
import { useState, useRef, useEffect, useCallback } from 'react'
import type { WorkspaceCreateErrorDisplay } from '@/lib/workspace/creation/workspace-create-error-format'
import { CONTEXTUAL_TOUR_ENABLE_AUTO_WORKSPACE_NAME_EVENT } from '@/lib/contextual-tours/contextual-tour-composer-events'
import { getJiraIssueKeyCasingSeedOptions } from '@/lib/work-items/jira/jira-issue-key-casing'
import type {
  SmartGitHubPrStartPointSelection,
  SmartSourceSelection
} from './linked-work-items/source-selection-decisions'
import {
  getInitialAutoManagedWorkspaceName,
  getInitialGitHubPrStartPointSelection
} from './composer-decisions'
import { useSetupChoiceStop } from './workspace-setup/use-setup-choice-stop'

export function useComposerAsyncState(
  groups: Pick<
    ComposerGroups,
    'composerTargetStore' | 'initialTargetState' | 'runtimeTargetSelection' | 'sourceContextState'
  >
) {
  const {
    initialChoices,
    initialGitHubWorkItem,
    initialName,
    initialNote,
    initialNoteIsAuto,
    initialRepoId
  } = groups.composerTargetStore
  const { selectedRepo } = groups.runtimeTargetSelection
  const { initialLinkedWorkItemSeed, name, note, setName, setNote } = groups.sourceContextState

  const [creating, setCreating] = useState(false)

  const [createError, setCreateError] = useState<WorkspaceCreateErrorDisplay | null>(null)

  const [createMultiple, setCreateMultiple] = useState(false)

  const [advancedOpen, setAdvancedOpen] = useState(false)

  const setupChoiceStop = useSetupChoiceStop(groups, setAdvancedOpen)

  const [initialAutoName] = useState(() =>
    initialChoices
      ? initialChoices.autoName
        ? initialName
        : ''
      : getInitialAutoManagedWorkspaceName({
          initialName,
          initialLinkedWorkItem: initialLinkedWorkItemSeed,
          ...getJiraIssueKeyCasingSeedOptions()
        })
  )
  const lastAutoNameRef = useRef<string>(initialAutoName)

  const nameRef = useRef<string>(name)

  const branchAutoNameRef = useRef<string>(initialChoices?.branchAutoName ?? '')

  // Track auto-prefilled PR notes separately so source changes never overwrite user text.
  const lastAutoNoteRef = useRef<string>(initialNoteIsAuto ? initialNote : '')

  // Read the latest note without rebuilding PR-selection callbacks on every keystroke.
  const noteRef = useRef<string>(note)

  useEffect(() => {
    nameRef.current = name
    noteRef.current = note
  }, [name, note])

  /** The refs keep the old text, so a source picked in the same tick can still replace it. */
  const clearAutoFilledText = useCallback((): void => {
    if (nameRef.current === lastAutoNameRef.current) {
      setName('')
    }
    if (noteRef.current === lastAutoNoteRef.current) {
      setNote('')
    }
  }, [setName, setNote])

  // Retain PR checkout intent while async refs resolve; lazy state accepts null without repeatedly seeding during render.
  const [initialSmartGitHubPrStartPointSelection] =
    useState<SmartGitHubPrStartPointSelection | null>(() =>
      getInitialGitHubPrStartPointSelection({
        item: initialGitHubWorkItem,
        linkedWorkItem: initialLinkedWorkItemSeed,
        repoId: selectedRepo?.id ?? initialRepoId
      })
    )
  const smartSourceSelectionRef = useRef<SmartSourceSelection | null>(
    initialSmartGitHubPrStartPointSelection
  )

  useEffect(() => {
    const clearAutoManagedName = (): void => {
      if (nameRef.current === lastAutoNameRef.current) {
        setName('')
        lastAutoNameRef.current = ''
        setCreateError(null)
      }
    }

    window.addEventListener(CONTEXTUAL_TOUR_ENABLE_AUTO_WORKSPACE_NAME_EVENT, clearAutoManagedName)
    return () => {
      window.removeEventListener(
        CONTEXTUAL_TOUR_ENABLE_AUTO_WORKSPACE_NAME_EVENT,
        clearAutoManagedName
      )
    }
  }, [setName])

  const composerRef = useRef<HTMLDivElement | null>(null)

  const nameInputRef = useRef<HTMLInputElement | null>(null)

  return {
    creating,
    setCreating,
    createError,
    setCreateError,
    createMultiple,
    setCreateMultiple,
    advancedOpen,
    setAdvancedOpen,
    ...setupChoiceStop,
    clearAutoFilledText,
    lastAutoNameRef,
    branchAutoNameRef,
    lastAutoNoteRef,
    noteRef,
    smartSourceSelectionRef,
    composerRef,
    nameInputRef
  }
}
