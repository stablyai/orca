import { useShallow } from '@/store/shallow'
import { useProjectGroupSetup } from './workspace-setup/use-project-group-setup'
import { useFolderSetupSupport } from '@/lib/workspace/creation/setup/folder-setup-support'
import type { ComposerGroups } from './composer-groups'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { createWorktreePathsSelector } from '@/store/workspaces/catalog/worktree-list-projections'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useMemo, useState } from 'react'
import {
  normalizeSparseDirectoryLines,
  sparseDirectoriesMatch
} from '../../../../shared/worktree/creation/sparse-directory-paths'
import {
  parseGitHubIssueOrPRNumber,
  parseGitHubIssueOrPRLink
} from '../../../../shared/github/repositories/links'
import { githubRepoIdentityKey } from '../../../../shared/github/repositories/repository-identity-key'
import { getWorkspaceSeedName } from '@/lib/workspace/creation/new-workspace'
import { getSetupConfig } from '../../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import { deriveWorkspaceSetupState } from '@/lib/workspace/creation/setup/workspace-setup-preparation'
import type { SparsePreset } from '../../../../shared/worktree/create-types'
import { useRetiredWorktreeNames } from '@/hooks/composer-state/workspace-identity/useRetiredWorktreeNames'
import { getSuggestedCreatureName } from '@/lib/workspace/creation/worktree-name-suggestions'
import { useTranslate } from '@/i18n/use-translate'
import { sparsePresetCacheKey } from '@/store/slices/worktrees/create/sparse-presets'
const EMPTY_SPARSE_PRESETS: SparsePreset[] = []

const NO_PATHS: Record<string, readonly string[]> = {}

export function useDerivedComposerState(
  groups: Pick<
    ComposerGroups,
    | 'composerTargetStore'
    | 'initialTargetState'
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
    | 'selectedRepoSlug'
    | 'setupHookCheck'
  >
) {
  const t = useTranslate()
  const { initialChoices, initialProjectGroupId, sparsePresetsByRepo } = groups.composerTargetStore
  const { selectedProjectGroup } = groups.initialTargetState
  const {
    isProjectGroupTarget,
    repoId,
    selectedRepo,
    selectedRepoExecutionHostId,
    selectedRepoHookContextKey,
    selectedRepoIsGit
  } = groups.runtimeTargetSelection
  const { name } = groups.sourceContextState
  const { linkedGitLabMR, linkedIssue, linkedPR } = groups.workspaceIdentityState
  const {
    setupDecision,
    setSparseDirectories,
    setSparseEnabled,
    setSparseSelectedPresetId,
    sparseDirectories,
    sparseEnabled,
    sparseSelectedPresetId
  } = groups.asyncComposerState
  const { selectedRepoSlug } = groups
  const { checkedHooksContextKey, yamlHooks } = groups.setupHookCheck

  const groupSetup = useProjectGroupSetup(
    groups.composerTargetStore.preparingWorkspace && isProjectGroupTarget
      ? selectedProjectGroup
      : null,
    selectedProjectGroup?.id === initialProjectGroupId ? initialChoices?.setupDecision : undefined
  )

  const sparsePresetsForRepo = selectedRepoExecutionHostId
    ? sparsePresetsByRepo[sparsePresetCacheKey(repoId, selectedRepoExecutionHostId)]
    : undefined

  const sparsePresets = sparsePresetsForRepo ?? EMPTY_SPARSE_PRESETS

  if (
    sparsePresetsForRepo &&
    sparseSelectedPresetId !== null &&
    sparseSelectedPresetId === initialChoices?.sparse?.presetId &&
    !sparsePresetsForRepo.some(({ id }) => id === sparseSelectedPresetId)
  ) {
    // Deleted since the draft was saved.
    setSparseEnabled(false)
    setSparseDirectories('')
    setSparseSelectedPresetId(null)
  }

  const normalizedSparseDirectories = useMemo(
    () => normalizeSparseDirectoryLines(sparseDirectories),
    [sparseDirectories]
  )

  // Edited directory selections become Custom; retain preset attribution only while paths still match.
  const effectivePresetId = useMemo(() => {
    if (!sparseSelectedPresetId) {
      return null
    }
    const selected = sparsePresets.find((preset) => preset.id === sparseSelectedPresetId)
    if (!selected) {
      return null
    }
    return sparseDirectoriesMatch(selected.directories, normalizedSparseDirectories)
      ? selected.id
      : null
  }, [normalizedSparseDirectories, sparsePresets, sparseSelectedPresetId])

  const sparseError = useMemo(() => {
    if (!sparseEnabled) {
      return null
    }
    if (!selectedRepoIsGit) {
      return null
    }
    if (selectedRepo?.connectionId) {
      return t(
        'auto.hooks.useComposerState.sparseError.localReposOnly',
        'Sparse checkout is only supported for local repos right now.'
      )
    }
    if (normalizedSparseDirectories.length === 0) {
      return t(
        'auto.hooks.useComposerState.sparseError.emptyDirectories',
        'Enter at least one repo-relative directory.'
      )
    }
    if (
      normalizedSparseDirectories.some((entry) => entry === '.' || entry.split('/').includes('..'))
    ) {
      return t(
        'auto.hooks.useComposerState.sparseError.invalidDirectories',
        'Use repo-relative directories, not root or parent paths.'
      )
    }
    return null
  }, [normalizedSparseDirectories, selectedRepo?.connectionId, selectedRepoIsGit, sparseEnabled, t])

  const parsedLinkedIssueNumber = useMemo(
    () => (linkedIssue.trim() ? parseGitHubIssueOrPRNumber(linkedIssue) : null),
    [linkedIssue]
  )

  // Recover pasted PR numbers when no picker populated linkedPR.
  const effectiveLinkedPR = useMemo<number | null>(() => {
    if (linkedPR !== null) {
      return linkedPR
    }
    const fromName = parseGitHubIssueOrPRLink(name)
    // Require the resolved selected-repo slug to match, preventing links to a foreign same-numbered PR.
    if (
      fromName &&
      fromName.type === 'pr' &&
      selectedRepoSlug &&
      githubRepoIdentityKey(fromName.slug) === githubRepoIdentityKey(selectedRepoSlug)
    ) {
      return fromName.number
    }
    return null
  }, [linkedPR, name, selectedRepoSlug])

  const currentYamlHooks = checkedHooksContextKey === selectedRepoHookContextKey ? yamlHooks : null

  const setupSupport = useFolderSetupSupport(selectedRepo)
  const setupSupported = setupSupport === 'supported'
  const setupConfig = useMemo(
    () => (selectedRepo && setupSupported ? getSetupConfig(selectedRepo, currentYamlHooks) : null),
    [currentYamlHooks, selectedRepo, setupSupported]
  )
  const isSetupCheckPending =
    setupSupport === 'pending' ||
    (setupSupported &&
      Boolean(selectedRepo) &&
      Boolean(selectedRepoHookContextKey) &&
      checkedHooksContextKey !== selectedRepoHookContextKey)
  const {
    setupPolicy,
    requiresExplicitSetupChoice,
    resolvedSetupDecision,
    shouldWaitForSetupCheck
  } = deriveWorkspaceSetupState(
    selectedRepo,
    setupConfig,
    setupDecision,
    setupSupport !== 'unsupported',
    isSetupCheckPending
  )

  // Blank unseeded names need globally unique creature names; exclude retired paths too.
  const [selectPaths] = useState(createWorktreePathsSelector)
  const usedPaths = useAppStoreFieldsWhen(
    groups.composerTargetStore.preparingWorkspace,
    ['worktreesByRepo'],
    useShallow((state) => selectPaths(selectWorktreesByRepo(state))),
    NO_PATHS
  )
  const retiredWorktreeNames = useRetiredWorktreeNames(
    groups.composerTargetStore.preparingWorkspace ? repoId : null,
    usedPaths[repoId]
  )
  const fallbackCreatureName = useMemo(
    () =>
      getSuggestedCreatureName(
        {
          used: Object.values(usedPaths).flatMap((paths) => paths.map((path) => ({ path })))
        },
        undefined,
        retiredWorktreeNames
      ),
    [usedPaths, retiredWorktreeNames]
  )

  const workspaceSeedName = useMemo(
    () =>
      getWorkspaceSeedName({
        explicitName: name,
        linkedIssueNumber: parsedLinkedIssueNumber,
        linkedPR,
        linkedGitLabMR,
        fallbackName: fallbackCreatureName
      }),
    [fallbackCreatureName, linkedGitLabMR, linkedPR, name, parsedLinkedIssueNumber]
  )

  return {
    groupSetup,
    sparsePresets,
    normalizedSparseDirectories,
    effectivePresetId,
    sparseError,
    parsedLinkedIssueNumber,
    effectiveLinkedPR,
    setupConfig,
    setupSupport,
    setupPolicy,
    requiresExplicitSetupChoice,
    resolvedSetupDecision,
    shouldWaitForSetupCheck,
    fallbackCreatureName,
    workspaceSeedName
  }
}
