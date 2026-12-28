import type { ComposerGroups } from './composer-groups'
import { useState, useRef, useEffect, useCallback } from 'react'
import type { WorkspaceCreateErrorDisplay } from '@/lib/workspace/creation/workspace-create-error-format'
import { CONTEXTUAL_TOUR_ENABLE_AUTO_WORKSPACE_NAME_EVENT } from '@/lib/contextual-tours/contextual-tour-composer-events'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { getJiraIssueKeyCasingSeedOptions } from '@/lib/work-items/jira/jira-issue-key-casing'
import type {
  SmartGitHubPrStartPointSelection,
  SmartSourceSelection
} from './linked-work-items/source-selection-decisions'
import {
  getInitialAutoManagedWorkspaceName,
  getInitialGitHubPrStartPointSelection
} from './composer-decisions'

export function useComposerAsyncState(
  groups: Pick<
    ComposerGroups,
    'composerTargetStore' | 'initialTargetState' | 'runtimeTargetSelection' | 'sourceContextState'
  >
) {
  const { initialChoices, initialGitHubWorkItem, initialName, initialNote, initialRepoId } =
    groups.composerTargetStore
  const { selectedProjectGroup } = groups.initialTargetState
  const { repoId, selectedRepo, selectedRepoConnectionId, selectedRepoExecutionHostId } =
    groups.runtimeTargetSelection
  const { initialLinkedWorkItemSeed, name, note, setName } = groups.sourceContextState

  const [creating, setCreating] = useState(false)

  const [createError, setCreateError] = useState<WorkspaceCreateErrorDisplay | null>(null)

  const [createMultiple, setCreateMultiple] = useState(false)

  const [advancedOpen, setAdvancedOpen] = useState(false)

  // A pending request (non-zero) opens Advanced and brings the Run/Skip choice into view once; the
  // choice clears it after revealing so a later remount (project switch) cannot replay it.
  const [setupChoiceRevealRequest, setSetupChoiceRevealRequest] = useState(0)
  const target = JSON.stringify(
    selectedProjectGroup
      ? ['group', getRepoExecutionHostId(selectedProjectGroup), selectedProjectGroup.id]
      : ['repo', selectedRepoExecutionHostId, selectedRepoConnectionId, repoId]
  )
  // Create can ask late: a hidden page waits until it shows, and another target drops the question.
  const isShown = useAppStateViewActive()
  const [revealTarget, setRevealTarget] = useState<string | null>(null)
  if (revealTarget !== null && isShown) {
    setRevealTarget(null)
    if (revealTarget === target) {
      setAdvancedOpen(true)
      setSetupChoiceRevealRequest(setupChoiceRevealRequest + 1)
    }
  }
  const revealSetupChoice = useCallback(() => setRevealTarget(target), [target])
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
