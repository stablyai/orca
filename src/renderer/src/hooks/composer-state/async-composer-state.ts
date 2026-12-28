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
import { keptSetupChoiceFor, type KeptSetupChoice } from './workspace-setup/kept-setup-choice'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'

export function useComposerAsyncState(
  groups: Pick<
    ComposerGroups,
    'composerTargetStore' | 'runtimeTargetSelection' | 'sourceContextState'
  >
) {
  const {
    initialChoices,
    initialGitHubWorkItem,
    initialName,
    initialNote,
    initialProjectGroupId,
    initialRepoId,
    initialWorkspaceTarget,
    keepsSetupChoice,
    repos
  } = groups.composerTargetStore
  const { selectedRepo, selectedRepoConnectionId } = groups.runtimeTargetSelection
  const { initialLinkedWorkItemSeed, name, note, setName } = groups.sourceContextState

  const [setupDecision, setSetupDecision] = useState<'run' | 'skip' | null>(null)
  const { repoId } = groups.runtimeTargetSelection
  const [lastKeptSetupChoice, setKeptSetupChoice] = useState<KeptSetupChoice | null>(
    // A project group keeps its own answer.
    initialRepoId && !initialProjectGroupId && initialChoices?.setupDecision
      ? {
          repoId: initialRepoId,
          decision: initialChoices.setupDecision,
          rowKey: initialChoices.setupDecisionRow,
          hostId: initialWorkspaceTarget?.hostId
        }
      : null
  )
  const keptSetupChoice = keptSetupChoiceFor(lastKeptSetupChoice, repoId, selectedRepo, repos)
  const selectedRowKey = selectedRepo && getRepoRowIdentity(selectedRepo)
  const chooseSetupDecision = useCallback(
    (decision: 'run' | 'skip'): void => {
      setSetupDecision(decision)
      if (keepsSetupChoice) {
        setKeptSetupChoice({ repoId, decision, rowKey: selectedRowKey })
      }
    },
    [keepsSetupChoice, repoId, selectedRowKey]
  )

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

  const selectedRepoConnectionIdRef = useRef(selectedRepoConnectionId)

  useEffect(() => {
    selectedRepoConnectionIdRef.current = selectedRepoConnectionId
  }, [selectedRepoConnectionId])

  return {
    setupDecision,
    setSetupDecision,
    keptSetupChoice,
    chooseSetupDecision,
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
    nameInputRef,
    selectedRepoConnectionIdRef
  }
}
