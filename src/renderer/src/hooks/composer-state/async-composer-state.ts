import type { ComposerGroups } from './composer-groups'
import { useState, useRef, useEffect, useCallback } from 'react'
import type { WorkspaceCreateErrorDisplay } from '@/lib/workspace/creation/workspace-create-error-format'
import { CONTEXTUAL_TOUR_ENABLE_AUTO_WORKSPACE_NAME_EVENT } from '@/lib/contextual-tours/contextual-tour-composer-events'
import { getJiraIssueKeyCasingSeedOptions } from '@/lib/work-items/jira/jira-issue-key-casing'
import type { SmartSourceSelection } from './linked-work-items/source-selection-decisions'
import {
  getInitialAutoManagedWorkspaceName,
  getInitialGitHubPrStartPointSelection,
  getInitialGitLabMrStartPointSelection
} from './composer-decisions'

export function useComposerAsyncState(
  groups: Pick<
    ComposerGroups,
    'composerTargetStore' | 'runtimeTargetSelection' | 'sourceContextState'
  >
) {
  const {
    initialBaseBranch,
    initialBaseBranchStartPoint,
    initialChoices,
    initialGitHubWorkItem,
    initialName,
    initialNote,
    initialRepoId
  } = groups.composerTargetStore
  const { selectedRepo } = groups.runtimeTargetSelection
  const { initialLinkedWorkItemSeed, name, note, setName } = groups.sourceContextState

  const [creating, setCreating] = useState(false)

  const [createError, setCreateError] = useState<WorkspaceCreateErrorDisplay | null>(null)

  const [createMultiple, setCreateMultiple] = useState(false)

  const [advancedOpen, setAdvancedOpen] = useState(false)

  // A pending request (non-zero) opens Advanced and brings the Run/Skip choice into view once; the
  // choice clears it after revealing so a later remount (project switch) cannot replay it.
  const [setupChoiceRevealRequest, setSetupChoiceRevealRequest] = useState(0)
  const revealSetupChoice = useCallback(() => {
    setAdvancedOpen(true)
    setSetupChoiceRevealRequest((current) => current + 1)
  }, [])
  const clearSetupChoiceReveal = useCallback(() => setSetupChoiceRevealRequest(0), [])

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
  const lastAutoNoteRef = useRef<string>(initialChoices?.autoNote ? initialNote : '')

  // Read the latest note without rebuilding PR-selection callbacks on every keystroke.
  const noteRef = useRef<string>(note)

  useEffect(() => {
    nameRef.current = name
    noteRef.current = note
  }, [name, note])

  // Retain review checkout intent while async refs resolve; lazy state accepts null without repeatedly seeding during render.
  const [initialReviewStartPointSelection] = useState<SmartSourceSelection | null>(() => {
    const review = {
      linkedWorkItem: initialLinkedWorkItemSeed,
      repoId: selectedRepo?.id ?? initialRepoId
    }
    return (
      getInitialGitHubPrStartPointSelection({ ...review, item: initialGitHubWorkItem }) ??
      getInitialGitLabMrStartPointSelection({
        ...review,
        baseWasPicked: Boolean(
          initialBaseBranch && (initialBaseBranchStartPoint ?? initialChoices?.branchIntent)
        ),
        mustResolve: initialChoices !== undefined && !initialBaseBranch
      })
    )
  })
  const smartSourceSelectionRef = useRef<SmartSourceSelection | null>(
    initialReviewStartPointSelection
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
    setupChoiceRevealRequest,
    revealSetupChoice,
    clearSetupChoiceReveal,
    lastAutoNameRef,
    branchAutoNameRef,
    lastAutoNoteRef,
    noteRef,
    smartSourceSelectionRef,
    composerRef,
    nameInputRef
  }
}
