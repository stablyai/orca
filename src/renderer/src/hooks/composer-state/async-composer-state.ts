import type { ComposerGroups } from './composer-groups'
import { useState, useRef, useEffect, useCallback } from 'react'
import type {
  OrcaHooks,
  SetupAgentStartupPolicy
} from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { WorkspaceCreateErrorDisplay } from '@/lib/workspace/creation/workspace-create-error-format'
import { CONTEXTUAL_TOUR_ENABLE_AUTO_WORKSPACE_NAME_EVENT } from '@/lib/contextual-tours/contextual-tour-composer-events'
import type { GitHubRepositoryIdentity } from '../../../../shared/github/repositories/repository-identity'
import { getRepoSetupAgentStartupPolicy } from '../../../../shared/workspace-setup/repo-hook-settings-defaults'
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
    keepsSetupChoice,
    newWorkspaceDraft,
    persistDraft
  } = groups.composerTargetStore
  const { selectedRepo, selectedRepoConnectionId } = groups.runtimeTargetSelection
  const { agentPrompt, draftLinkedWorkItemSeed, initialLinkedWorkItemSeed, name, note, setName } =
    groups.sourceContextState

  const [yamlHooks, setYamlHooks] = useState<OrcaHooks | null>(null)

  const [checkedHooksContextKey, setCheckedHooksContextKey] = useState<string | null>(null)

  const [setupDecision, setSetupDecision] = useState<'run' | 'skip' | null>(null)
  const { repoId } = groups.runtimeTargetSelection
  const [keptSetupChoice, setKeptSetupChoice] = useState(
    // A project group keeps its own answer.
    initialRepoId && !initialProjectGroupId && initialChoices?.setupDecision
      ? { repoId: initialRepoId, decision: initialChoices.setupDecision }
      : null
  )
  const chooseSetupDecision = useCallback(
    (decision: 'run' | 'skip'): void => {
      setSetupDecision(decision)
      if (keepsSetupChoice) {
        setKeptSetupChoice({ repoId, decision })
      }
    },
    [keepsSetupChoice, repoId]
  )

  const [setupAgentStartupPolicy, setSetupAgentStartupPolicy] = useState<SetupAgentStartupPolicy>(
    () => getRepoSetupAgentStartupPolicy(selectedRepo)
  )

  const setupAgentStartupPolicyRef = useRef(setupAgentStartupPolicy)

  useEffect(() => {
    setupAgentStartupPolicyRef.current = setupAgentStartupPolicy
  }, [setupAgentStartupPolicy])

  const setupAgentStartupPolicySaveRef = useRef<{
    repoId: string
    policy: SetupAgentStartupPolicy
    promise: Promise<boolean>
  } | null>(null)

  const setupAgentStartupPolicyDraftRef = useRef<{
    repoId: string
    policy: SetupAgentStartupPolicy
  } | null>(null)

  const [creating, setCreating] = useState(false)

  const [createError, setCreateError] = useState<WorkspaceCreateErrorDisplay | null>(null)

  const [createMultiple, setCreateMultiple] = useState(false)

  const [advancedOpen, setAdvancedOpen] = useState(
    persistDraft ? Boolean((newWorkspaceDraft?.note ?? '').trim()) : false
  )

  // A pending request (non-zero) opens Advanced and brings the Run/Skip choice into view once; the
  // choice clears it after revealing so a later remount (project switch) cannot replay it.
  const [setupChoiceRevealRequest, setSetupChoiceRevealRequest] = useState(0)
  const revealSetupChoice = useCallback(() => {
    setAdvancedOpen(true)
    setSetupChoiceRevealRequest((current) => current + 1)
  }, [])
  const clearSetupChoiceReveal = useCallback(() => setSetupChoiceRevealRequest(0), [])

  const initialSparse = initialChoices?.sparse
  const [sparseEnabled, setSparseEnabled] = useState(initialSparse !== undefined)

  const [sparseDirectories, setSparseDirectories] = useState(initialSparse?.directories ?? '')

  const [sparseSelectedPresetId, setSparseSelectedPresetId] = useState<string | null>(
    initialSparse?.presetId ?? null
  )

  const lastAutoNameRef = useRef<string>(undefined!)
  lastAutoNameRef.current ??= initialChoices
    ? initialChoices.autoName
      ? initialName
      : ''
    : getInitialAutoManagedWorkspaceName({
        draftName: persistDraft ? newWorkspaceDraft?.name : null,
        draftLinkedWorkItem: persistDraft ? draftLinkedWorkItemSeed : null,
        initialName,
        initialLinkedWorkItem: initialLinkedWorkItemSeed,
        ...getJiraIssueKeyCasingSeedOptions()
      })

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

  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null)

  const promptCaretFrameRef = useRef<number | null>(null)

  const nameInputRef = useRef<HTMLInputElement | null>(null)

  // Keep the once-mounted drop listener fresh without resubscribing and reordering composerDropStack.
  const agentPromptRef = useRef(agentPrompt)

  const selectedRepoConnectionIdRef = useRef(selectedRepoConnectionId)

  // Why: compare the full host-aware identity before linking a pasted PR URL to this repo.
  const [selectedRepoSlug, setSelectedRepoSlug] = useState<GitHubRepositoryIdentity | null>(null)

  const selectedRepoPath = selectedRepo?.path

  useEffect(() => {
    agentPromptRef.current = agentPrompt
    selectedRepoConnectionIdRef.current = selectedRepoConnectionId
  }, [agentPrompt, selectedRepoConnectionId])

  return {
    yamlHooks,
    setYamlHooks,
    checkedHooksContextKey,
    setCheckedHooksContextKey,
    setupDecision,
    setSetupDecision,
    keptSetupChoice,
    chooseSetupDecision,
    setupAgentStartupPolicy,
    setSetupAgentStartupPolicy,
    setupAgentStartupPolicyRef,
    setupAgentStartupPolicySaveRef,
    setupAgentStartupPolicyDraftRef,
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
    sparseEnabled,
    setSparseEnabled,
    sparseDirectories,
    setSparseDirectories,
    sparseSelectedPresetId,
    setSparseSelectedPresetId,
    lastAutoNameRef,
    branchAutoNameRef,
    lastAutoNoteRef,
    noteRef,
    smartSourceSelectionRef,
    composerRef,
    promptTextareaRef,
    promptCaretFrameRef,
    nameInputRef,
    agentPromptRef,
    selectedRepoConnectionIdRef,
    selectedRepoSlug,
    setSelectedRepoSlug,
    selectedRepoPath
  }
}
