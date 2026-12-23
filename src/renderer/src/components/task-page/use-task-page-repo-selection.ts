import type { TaskPageStoreBindingsModel } from './use-task-page-store-bindings'
import { useMemo, useState, useRef, useEffect, useCallback, type SetStateAction } from 'react'
import {
  getTaskEligibleRepos,
  normalizeTaskRepoSelection,
  getInitialTaskRepoSelection,
  getTaskProjectPickerGroups
} from '../../../../shared/work-items/task-repo-selection'
import { areStringSetsEqual } from '@/components/task-page/task-page-string-set-equality'
import { buildSelectedReposKey } from '@/components/task-page/task-page-work-item-pagination'
import {
  normalizeVisibleTaskProviders,
  restoreAvailableDefaultTaskProvider,
  resolveVisibleTaskProvider,
  type TaskProvider
} from '../../../../shared/work-items/task-providers'
import {
  getSourceOptions,
  getGitHubModeButtons,
  getLinearModeOptions,
  getJiraPresets,
  getGitLabIssueFilters,
  getGitLabMRFilters,
  getLinearViewOptions,
  getLinearGroupOptions,
  getLinearOrderOptions,
  getLinearDisplayProperties
} from '@/components/task-page/task-page-localized-options'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { getTaskPageRepoSourceContext } from '../../lib/work-items/task-repo-source-context'
export function useTaskPageRepoSelection(model: TaskPageStoreBindingsModel) {
  const {
    settings,
    pageData,
    repos,
    updateSettings,
    linearStatus,
    preflightStatus,
    jiraStatus,
    preflightStatusCurrent,
    linearConnected
  } = model
  const eligibleRepos = useMemo(() => getTaskEligibleRepos(repos), [repos])

  const initialPreselectedRepoId = pageData.replaceRepoSelection
    ? pageData.preselectedRepoId
    : undefined
  const resolvedInitialSelection = useMemo<ReadonlySet<string>>(
    () =>
      getInitialTaskRepoSelection(
        eligibleRepos,
        initialPreselectedRepoId,
        settings?.defaultRepoSelection
      ),
    [eligibleRepos, initialPreselectedRepoId, settings?.defaultRepoSelection]
  )
  const [repoSelection, setRepoSelectionState] =
    useState<ReadonlySet<string>>(resolvedInitialSelection)
  const lastPageDataRef = useRef(pageData)
  const pendingPreselectedRepoIdRef = useRef<string | null>(
    pageData.replaceRepoSelection && pageData.preselectedRepoId ? pageData.preselectedRepoId : null
  )
  const explicitShortcutSelectionRef = useRef<boolean>(
    Boolean(pageData.replaceRepoSelection && pageData.preselectedRepoId)
  )
  const setRepoSelection = useCallback((next: SetStateAction<ReadonlySet<string>>) => {
    pendingPreselectedRepoIdRef.current = null
    explicitShortcutSelectionRef.current = false
    setRepoSelectionState(next)
  }, [])
  const taskPickerGroups = useMemo(
    () => getTaskProjectPickerGroups(eligibleRepos, repoSelection),
    [eligibleRepos, repoSelection]
  )
  const taskPickerRepos = useMemo(
    () => taskPickerGroups.map((group) => group.repo),
    [taskPickerGroups]
  )

  // Prune removed repos while preserving sticky-all and unchanged Set identity to avoid fetch churn.
  const prevTaskPickerCountRef = useRef(taskPickerRepos.length)
  useEffect(() => {
    const prevCount = prevTaskPickerCountRef.current
    prevTaskPickerCountRef.current = taskPickerRepos.length
    const eligibleIds = new Set(eligibleRepos.map((r) => r.id))
    const wasAll =
      !explicitShortcutSelectionRef.current && repoSelection.size === prevCount && prevCount > 0
    const pruned = new Set<string>()
    for (const id of repoSelection) {
      if (eligibleIds.has(id)) {
        pruned.add(id)
      }
    }
    if (wasAll) {
      const allNow = new Set(taskPickerRepos.map((repo) => repo.id))
      if (!areStringSetsEqual(allNow, repoSelection)) {
        setRepoSelectionState(allNow)
      }
      return
    }
    if (pruned.size === 0 && eligibleIds.size === 0) {
      return
    }
    if (pruned.size === 0 && !pendingPreselectedRepoIdRef.current) {
      explicitShortcutSelectionRef.current = false
    }
    const normalized = normalizeTaskRepoSelection(eligibleRepos, pruned)
    if (!areStringSetsEqual(normalized, repoSelection)) {
      setRepoSelectionState(normalized)
    }
  }, [eligibleRepos, repoSelection, taskPickerRepos])
  // Run after catalog pruning so a delayed pending preselection wins over sticky-all/default normalization in the same commit.
  useEffect(() => {
    if (pageData !== lastPageDataRef.current) {
      lastPageDataRef.current = pageData
      if (pageData.replaceRepoSelection && pageData.preselectedRepoId) {
        pendingPreselectedRepoIdRef.current = pageData.preselectedRepoId
        explicitShortcutSelectionRef.current = true
      } else {
        pendingPreselectedRepoIdRef.current = null
      }
    }
    const pendingRepoId = pendingPreselectedRepoIdRef.current
    if (!pendingRepoId || !eligibleRepos.some((repo) => repo.id === pendingRepoId)) {
      return
    }
    pendingPreselectedRepoIdRef.current = null
    const nextSelection = new Set([pendingRepoId])
    setRepoSelectionState((current) =>
      areStringSetsEqual(current, nextSelection) ? current : nextSelection
    )
  }, [eligibleRepos, pageData])
  const selectedRepos = useMemo(
    () => eligibleRepos.filter((r) => repoSelection.has(r.id)),
    [eligibleRepos, repoSelection]
  )

  // Reuse this provider-independent key while GitLab supplies no projectRef; adding one requires GitLab provider identity in the key.
  const selectedReposKey = useMemo(
    () => buildSelectedReposKey(selectedRepos, (r) => getTaskPageRepoSourceContext(r, 'github')),
    [selectedRepos]
  )

  const primaryRepo = selectedRepos[0] ?? null
  const linearWorkspaces = linearStatus.workspaces ?? []
  const selectedLinearWorkspaceId =
    linearStatus.selectedWorkspaceId ??
    linearStatus.activeWorkspaceId ??
    linearWorkspaces[0]?.id ??
    null
  const selectedLinearWorkspace =
    selectedLinearWorkspaceId && selectedLinearWorkspaceId !== 'all'
      ? (linearWorkspaces.find((workspace) => workspace.id === selectedLinearWorkspaceId) ?? null)
      : null
  const jiraSites = useMemo(() => jiraStatus.sites ?? [], [jiraStatus.sites])
  const selectedJiraSiteId =
    jiraStatus.selectedSiteId ?? jiraStatus.activeSiteId ?? jiraSites[0]?.id ?? null
  const selectedJiraSite =
    selectedJiraSiteId && selectedJiraSiteId !== 'all'
      ? (jiraSites.find((site) => site.id === selectedJiraSiteId) ?? null)
      : null
  const preferredVisibleTaskProviders = useMemo(
    () => normalizeVisibleTaskProviders(settings?.visibleTaskProviders),
    [settings?.visibleTaskProviders]
  )
  const defaultTaskSource = settings?.defaultTaskSource ?? 'github'
  const visibleTaskProviders = useMemo(
    () =>
      restoreAvailableDefaultTaskProvider(
        preferredVisibleTaskProviders,
        {
          gitlabInstalled: preflightStatusCurrent && preflightStatus?.glab?.installed === true,
          linearConnected: linearConnected === true
        },
        defaultTaskSource
      ),
    [
      defaultTaskSource,
      linearConnected,
      preferredVisibleTaskProviders,
      preflightStatusCurrent,
      preflightStatus?.glab?.installed
    ]
  )
  const sourceOptions = getSourceOptions()
  const githubModeButtons = getGitHubModeButtons()
  const linearModeOptions = getLinearModeOptions()
  const jiraPresets = getJiraPresets()
  const gitLabIssueFilters = getGitLabIssueFilters()
  const gitLabMRFilters = getGitLabMRFilters()
  const linearViewOptions = getLinearViewOptions()
  const linearGroupOptions = getLinearGroupOptions()
  const linearOrderOptions = getLinearOrderOptions()
  const linearDisplayPropertyOptions = getLinearDisplayProperties()
  const visibleSourceOptions = useMemo(
    () => sourceOptions.filter((source) => visibleTaskProviders.includes(source.id)),
    [sourceOptions, visibleTaskProviders]
  )
  const hideTaskSource = useCallback(
    (provider: TaskProvider, label: string) => {
      const visibleWithoutProvider = preferredVisibleTaskProviders.filter(
        (visibleProvider) => visibleProvider !== provider
      )
      // Empty provider lists mean all, so hiding one source must leave another selected.
      const nextVisibleTaskProviders: TaskProvider[] =
        visibleWithoutProvider.length > 0 ? visibleWithoutProvider : ['github']
      const nextDefaultTaskSource = resolveVisibleTaskProvider(
        defaultTaskSource,
        nextVisibleTaskProviders
      )
      void updateSettings({
        visibleTaskProviders: nextVisibleTaskProviders,
        defaultTaskSource: nextDefaultTaskSource
      }).catch(() => {
        toast.error(
          translate('auto.components.TaskPage.e9139db03f', 'Failed to hide {{value0}}.', {
            value0: label
          })
        )
      })
    },
    [defaultTaskSource, preferredVisibleTaskProviders, updateSettings]
  )

  // Seed preset/query synchronously to avoid a throwaway initial empty-query request.
  const nextModel = model as typeof model & {
    eligibleRepos: typeof eligibleRepos
    resolvedInitialSelection: typeof resolvedInitialSelection
    repoSelection: typeof repoSelection
    setRepoSelection: typeof setRepoSelection
    restoreRepoSelection: typeof setRepoSelectionState
    taskPickerGroups: typeof taskPickerGroups
    taskPickerRepos: typeof taskPickerRepos
    prevTaskPickerCountRef: typeof prevTaskPickerCountRef
    selectedRepos: typeof selectedRepos
    selectedReposKey: typeof selectedReposKey
    primaryRepo: typeof primaryRepo
    linearWorkspaces: typeof linearWorkspaces
    selectedLinearWorkspaceId: typeof selectedLinearWorkspaceId
    selectedLinearWorkspace: typeof selectedLinearWorkspace
    jiraSites: typeof jiraSites
    selectedJiraSiteId: typeof selectedJiraSiteId
    selectedJiraSite: typeof selectedJiraSite
    preferredVisibleTaskProviders: typeof preferredVisibleTaskProviders
    defaultTaskSource: typeof defaultTaskSource
    visibleTaskProviders: typeof visibleTaskProviders
    sourceOptions: typeof sourceOptions
    githubModeButtons: typeof githubModeButtons
    linearModeOptions: typeof linearModeOptions
    jiraPresets: typeof jiraPresets
    gitLabIssueFilters: typeof gitLabIssueFilters
    gitLabMRFilters: typeof gitLabMRFilters
    linearViewOptions: typeof linearViewOptions
    linearGroupOptions: typeof linearGroupOptions
    linearOrderOptions: typeof linearOrderOptions
    linearDisplayPropertyOptions: typeof linearDisplayPropertyOptions
    visibleSourceOptions: typeof visibleSourceOptions
    hideTaskSource: typeof hideTaskSource
  }
  nextModel.eligibleRepos = eligibleRepos
  nextModel.resolvedInitialSelection = resolvedInitialSelection
  nextModel.repoSelection = repoSelection
  nextModel.setRepoSelection = setRepoSelection
  nextModel.restoreRepoSelection = setRepoSelectionState
  nextModel.taskPickerGroups = taskPickerGroups
  nextModel.taskPickerRepos = taskPickerRepos
  nextModel.prevTaskPickerCountRef = prevTaskPickerCountRef
  nextModel.selectedRepos = selectedRepos
  nextModel.selectedReposKey = selectedReposKey
  nextModel.primaryRepo = primaryRepo
  nextModel.linearWorkspaces = linearWorkspaces
  nextModel.selectedLinearWorkspaceId = selectedLinearWorkspaceId
  nextModel.selectedLinearWorkspace = selectedLinearWorkspace
  nextModel.jiraSites = jiraSites
  nextModel.selectedJiraSiteId = selectedJiraSiteId
  nextModel.selectedJiraSite = selectedJiraSite
  nextModel.preferredVisibleTaskProviders = preferredVisibleTaskProviders
  nextModel.defaultTaskSource = defaultTaskSource
  nextModel.visibleTaskProviders = visibleTaskProviders
  nextModel.sourceOptions = sourceOptions
  nextModel.githubModeButtons = githubModeButtons
  nextModel.linearModeOptions = linearModeOptions
  nextModel.jiraPresets = jiraPresets
  nextModel.gitLabIssueFilters = gitLabIssueFilters
  nextModel.gitLabMRFilters = gitLabMRFilters
  nextModel.linearViewOptions = linearViewOptions
  nextModel.linearGroupOptions = linearGroupOptions
  nextModel.linearOrderOptions = linearOrderOptions
  nextModel.linearDisplayPropertyOptions = linearDisplayPropertyOptions
  nextModel.visibleSourceOptions = visibleSourceOptions
  nextModel.hideTaskSource = hideTaskSource
  return nextModel
}
export type TaskPageRepoSelectionModel = ReturnType<typeof useTaskPageRepoSelection>
