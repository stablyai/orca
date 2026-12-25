import { useProjectGroupSetup } from './workspace-setup/use-project-group-setup'
import { useFolderSetupSupport } from '@/lib/workspace/creation/setup/folder-setup-support'
import type { ComposerGroups } from './composer-groups'
import { useMemo } from 'react'
import {
  normalizeSparseDirectoryLines,
  sparseDirectoriesMatch
} from '../../../../shared/worktree/creation/sparse-directory-paths'
import {
  parseGitHubIssueOrPRNumber,
  parseGitHubIssueOrPRLink
} from '../../../../shared/github/repositories/links'
import { normalizeGitHubLinkQuery } from '../../../../shared/new-workspace/github-links'
import { githubRepoIdentityKey } from '../../../../shared/github/repositories/repository-identity-key'
import { getWorkspaceSourceProvider } from '../../../../shared/new-workspace/workspace-source'
import {
  canUseIssueCommandForLinkedItemProvider,
  getWorkspaceSeedName,
  DEFAULT_ISSUE_COMMAND_TEMPLATE,
  renderIssueCommandTemplate
} from '@/lib/workspace/creation/new-workspace'
import { getSetupConfig } from '../../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import { deriveWorkspaceSetupState } from '@/lib/workspace/creation/setup/workspace-setup-preparation'
import type { SparsePreset } from '../../../../shared/worktree/create-types'
import { useRetiredWorktreeNames } from '@/hooks/composer-state/workspace-identity/useRetiredWorktreeNames'
import { getSuggestedCreatureName } from '@/lib/workspace/creation/worktree-name-suggestions'
import { useTranslate } from '@/i18n/use-translate'
const EMPTY_SPARSE_PRESETS: SparsePreset[] = []

export function useDerivedComposerState(
  groups: Pick<
    ComposerGroups,
    | 'composerTargetStore'
    | 'initialTargetState'
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
  >
) {
  const t = useTranslate()
  const { enableIssueAutomation, sparsePresetsByRepo, worktreesByRepo } = groups.composerTargetStore
  const { selectedProjectGroup } = groups.initialTargetState
  const {
    isProjectGroupTarget,
    repoId,
    selectedRepo,
    selectedRepoHookContextKey,
    selectedRepoIsGit
  } = groups.runtimeTargetSelection
  const { agentPrompt, linkedWorkItem, name } = groups.sourceContextState
  const { linkedGitLabMR, linkedIssue, linkedPR } = groups.workspaceIdentityState
  const {
    checkedHooksContextKey,
    hasLoadedIssueCommand,
    issueCommandTemplate,
    linkDebouncedQuery,
    linkDirectItem,
    linkItems,
    selectedRepoSlug,
    setupDecision,
    sparseDirectories,
    sparseEnabled,
    sparseSelectedPresetId,
    yamlHooks
  } = groups.asyncComposerState

  const groupSetup = useProjectGroupSetup(isProjectGroupTarget ? selectedProjectGroup : null)

  const sparsePresetsForRepo = sparsePresetsByRepo[repoId]

  const sparsePresets = sparsePresetsForRepo ?? EMPTY_SPARSE_PRESETS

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
  const linkedWorkItemProvider = linkedWorkItem ? getWorkspaceSourceProvider(linkedWorkItem) : null

  // Blank unseeded names need globally unique creature names; exclude retired paths too.
  const retiredNamesRefreshKey = useMemo(
    () =>
      (worktreesByRepo[repoId] ?? [])
        .map((worktree) => worktree.path)
        .sort()
        .join('\0'),
    [repoId, worktreesByRepo]
  )

  const retiredWorktreeNames = useRetiredWorktreeNames(repoId, retiredNamesRefreshKey)

  const fallbackCreatureName = useMemo(
    () => getSuggestedCreatureName(worktreesByRepo, undefined, retiredWorktreeNames),
    [worktreesByRepo, retiredWorktreeNames]
  )

  const workspaceSeedName = useMemo(
    () =>
      getWorkspaceSeedName({
        explicitName: name,
        prompt: agentPrompt,
        linkedIssueNumber: parsedLinkedIssueNumber,
        linkedPR,
        linkedGitLabMR,
        fallbackName: fallbackCreatureName
      }),
    [agentPrompt, fallbackCreatureName, linkedGitLabMR, linkedPR, name, parsedLinkedIssueNumber]
  )

  // Why: Jira/Linear use sentinel numbers that are invalid in legacy {{issue}} templates.
  const shouldApplyLinkedOnlyTemplate =
    enableIssueAutomation &&
    !agentPrompt.trim() &&
    Boolean(linkedWorkItem) &&
    hasLoadedIssueCommand &&
    canUseIssueCommandForLinkedItemProvider(linkedWorkItemProvider)

  const linkedOnlyTemplatePrompt = useMemo(() => {
    if (!shouldApplyLinkedOnlyTemplate || !linkedWorkItem) {
      return ''
    }
    const template = issueCommandTemplate.trim() || DEFAULT_ISSUE_COMMAND_TEMPLATE
    return renderIssueCommandTemplate(template, {
      issueNumber: linkedWorkItem.type === 'issue' ? linkedWorkItem.number : null,
      artifactUrl: linkedWorkItem.url
    })
  }, [issueCommandTemplate, linkedWorkItem, shouldApplyLinkedOnlyTemplate])

  const normalizedLinkQuery = useMemo(
    () => normalizeGitHubLinkQuery(linkDebouncedQuery),
    [linkDebouncedQuery]
  )

  const filteredLinkItems = useMemo(() => {
    if (normalizedLinkQuery.tooLarge) {
      return []
    }
    if (normalizedLinkQuery.directNumber !== null) {
      return linkDirectItem ? [linkDirectItem] : []
    }

    const query = normalizedLinkQuery.query.trim().toLowerCase()
    if (!query) {
      return linkItems
    }

    return linkItems.filter((item) => {
      const text = [
        item.type,
        item.number,
        item.title,
        item.author ?? '',
        item.labels.join(' '),
        item.branchName ?? '',
        item.baseRefName ?? ''
      ]
        .join(' ')
        .toLowerCase()
      return text.includes(query)
    })
  }, [
    linkDirectItem,
    linkItems,
    normalizedLinkQuery.directNumber,
    normalizedLinkQuery.query,
    normalizedLinkQuery.tooLarge
  ])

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
    workspaceSeedName,
    shouldApplyLinkedOnlyTemplate,
    linkedOnlyTemplatePrompt,
    normalizedLinkQuery,
    filteredLinkItems
  }
}
