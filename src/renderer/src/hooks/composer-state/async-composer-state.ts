import type { ComposerGroups } from './composer-groups'
import { useState, useRef, useEffect, useCallback } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { currentStartPage, findStartPage } from '@/store/slices/ui/start-page-state'
import { getSelectedNewWorkspaceProjectOptionId } from '@/lib/workspace/creation/new-workspace-project-options'
import type { WorkspaceCreateErrorDisplay } from '@/lib/workspace/creation/workspace-create-error-format'
import { CONTEXTUAL_TOUR_ENABLE_AUTO_WORKSPACE_NAME_EVENT } from '@/lib/contextual-tours/contextual-tour-composer-events'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId
} from '#shared/execution-host/execution-host'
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
  const {
    draftScopeKey,
    initialChoices,
    initialGitHubWorkItem,
    initialName,
    initialNote,
    initialNoteIsAuto,
    initialRepoId,
    isInFront,
    isSubmissionCancelled
  } = groups.composerTargetStore
  const { selectedProjectGroup } = groups.initialTargetState
  const {
    projectOptions,
    repoId,
    selectedProjectHostSetupId,
    selectedProjectId,
    selectedRepo,
    selectedRepoExecutionHostId
  } = groups.runtimeTargetSelection
  const { initialLinkedWorkItemSeed, name, note, setName, setNote } = groups.sourceContextState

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
      : [
          'repo',
          selectedRepoExecutionHostId,
          selectedRepo && getRepoSshConnectionId(selectedRepo),
          repoId
        ]
  )
  const readSelectedTarget = useLatestHandler(() => target)
  const targetOptionId = getSelectedNewWorkspaceProjectOptionId(
    projectOptions,
    selectedProjectId,
    selectedProjectHostSetupId,
    selectedRepoExecutionHostId
  )
  const targetName =
    projectOptions.find(({ id }) => id === targetOptionId)?.displayName ?? selectedRepo?.displayName
  // Create can ask late: a hidden page waits until it shows, and another target drops the question.
  const isShown = useAppStateViewActive()
  const [revealTarget, setRevealTarget] = useState<string | null>(null)
  const [hasStoppedForSetup, setHasStoppedForSetup] = useState(false)
  if (revealTarget !== null && isShown) {
    setRevealTarget(null)
    if (revealTarget === target) {
      setAdvancedOpen(true)
      setSetupChoiceRevealRequest(setupChoiceRevealRequest + 1)
    }
  }
  /** Create stops here for want of a Run/Skip choice; a form that can't show it says so, unless something else does. */
  const stopForSetupChoice = useCallback(
    (isHandedOff = false): void => {
      setRevealTarget(target)
      setHasStoppedForSetup(true)
      if (isHandedOff || isSubmissionCancelled()) {
        return
      }
      if (isInFront?.() !== false) {
        if (readSelectedTarget() !== target) {
          toast.message(
            translate(
              'auto.lib.composerCreateHandoff.needsSetupChoice',
              'No workspace was made for {{project}}. Pick it again and choose whether to run its setup.',
              { project: targetName }
            )
          )
        }
        return
      }
      const page = draftScopeKey && findStartPage(useAppStore.getState().startPages, draftScopeKey)
      // A group's written draft gets its own notice, with Reopen.
      if (!selectedProjectGroup || !page || currentStartPage(page).draft.text === '') {
        toast.message(
          translate(
            'auto.lib.composerCreateHandoff.needsInput',
            'Worktree was not created because it needs more input.'
          )
        )
      }
    },
    [
      draftScopeKey,
      isInFront,
      isSubmissionCancelled,
      readSelectedTarget,
      selectedProjectGroup,
      target,
      targetName
    ]
  )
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
    setupChoiceRevealRequest,
    stopForSetupChoice,
    hasStoppedForSetup,
    clearSetupChoiceReveal,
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
