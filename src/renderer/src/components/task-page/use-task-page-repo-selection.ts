import { recomputeOn } from '@/lib/recompute-on'
import type { TaskPageGroups } from './task-page-groups'
import { appStoreActions } from '@/store/actions'
import { useMemo, useState, useRef, useEffect, useCallback } from 'react'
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
  resolveVisibleTaskSource,
  type TaskProvider,
  type TaskSourceId
} from '../../../../shared/work-items/task-providers'
import { createTaskSourceHandlerRegistry } from '#shared/work-items/task-source-handlers'
import { usePluginTaskSources } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { resolvePluginPanelIcon } from '@/components/right-sidebar/plugin-panels/plugin-panel-activity-items'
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

const readLocalizedOptions = () => ({
  sourceOptions: getSourceOptions(),
  githubModeButtons: getGitHubModeButtons(),
  linearModeOptions: getLinearModeOptions(),
  jiraPresets: getJiraPresets(),
  gitLabIssueFilters: getGitLabIssueFilters(),
  gitLabMRFilters: getGitLabMRFilters(),
  linearViewOptions: getLinearViewOptions(),
  linearGroupOptions: getLinearGroupOptions(),
  linearOrderOptions: getLinearOrderOptions(),
  linearDisplayPropertyOptions: getLinearDisplayProperties()
})

function useTaskPageListOptions({
  languageRevision,
  settings,
  preflightStatus,
  preflightStatusCurrent,
  linearConnected,
  selectedRepos
}: {
  languageRevision: number
  settings: TaskPageGroups['taskPage']['settings']
  preflightStatus: TaskPageGroups['providerStatus']['preflightStatus']
  preflightStatusCurrent: boolean
  linearConnected: boolean
  selectedRepos: TaskPageGroups['repoCatalog']['repos']
}) {
  const { updateSettings } = appStoreActions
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
  const pluginTaskSources = usePluginTaskSources()
  const localizedOptions = recomputeOn([languageRevision], readLocalizedOptions)
  const { sourceOptions } = localizedOptions
  const visibleTaskSources = useMemo<TaskSourceId[]>(
    () => [...visibleTaskProviders, ...pluginTaskSources.map((source) => source.sourceKey)],
    [pluginTaskSources, visibleTaskProviders]
  )
  const visibleSourceOptions = useMemo<
    {
      id: TaskSourceId
      label: string
      Icon: React.ComponentType<{ className?: string }>
      disabled?: boolean
      isPlugin?: true
    }[]
  >(
    () => [
      ...sourceOptions.filter((source) => visibleTaskProviders.includes(source.id)),
      ...pluginTaskSources.map((source) => ({
        id: source.sourceKey,
        label: source.title,
        Icon: resolvePluginPanelIcon(source.icon, source.iconPath),
        isPlugin: true as const
      }))
    ],
    [pluginTaskSources, sourceOptions, visibleTaskProviders]
  )
  const taskSourceHandlerRegistry = useMemo(
    () => createTaskSourceHandlerRegistry({ visibleTaskProviders, pluginTaskSources }),
    [pluginTaskSources, visibleTaskProviders]
  )
  const resolvedHandlersForSelectedRepos = useMemo(
    () => taskSourceHandlerRegistry.resolveForRepos(selectedRepos),
    [selectedRepos, taskSourceHandlerRegistry]
  )
  const fallbackPluginTaskSources = useMemo(() => {
    const byKey = new Map<TaskSourceId, (typeof pluginTaskSources)[number]>(
      pluginTaskSources.map((source) => [source.sourceKey, source])
    )
    return resolvedHandlersForSelectedRepos.fallbacks.flatMap((handler) => {
      const source = byKey.get(handler.id)
      return source ? [source] : []
    })
  }, [pluginTaskSources, resolvedHandlersForSelectedRepos.fallbacks])
  const hideTaskSource = useCallback(
    (provider: TaskProvider, label: string) => {
      const visibleWithoutProvider = preferredVisibleTaskProviders.filter(
        (visibleProvider) => visibleProvider !== provider
      )
      // Empty provider lists mean all, so hiding one source must leave another selected.
      const nextVisibleTaskProviders: TaskProvider[] =
        visibleWithoutProvider.length > 0 ? visibleWithoutProvider : ['github']
      const nextVisibleTaskSources: TaskSourceId[] = [
        ...nextVisibleTaskProviders,
        ...pluginTaskSources.map((source) => source.sourceKey)
      ]
      const nextDefaultTaskSource = resolveVisibleTaskSource(
        defaultTaskSource,
        nextVisibleTaskSources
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
    [defaultTaskSource, pluginTaskSources, preferredVisibleTaskProviders, updateSettings]
  )

  return {
    defaultTaskSource,
    visibleTaskProviders,
    pluginTaskSources,
    visibleTaskSources,
    taskSourceHandlerRegistry,
    fallbackPluginTaskSources,
    ...localizedOptions,
    visibleSourceOptions,
    hideTaskSource
  }
}

export function useTaskPageRepoSelection(
  groups: Pick<TaskPageGroups, 'taskPage' | 'repoCatalog' | 'providerStatus'>
) {
  const { languageRevision, settings, pageData } = groups.taskPage
  const { repos } = groups.repoCatalog
  const { linearStatus, preflightStatus, jiraStatus, preflightStatusCurrent, linearConnected } =
    groups.providerStatus
  const eligibleRepos = useMemo(() => getTaskEligibleRepos(repos), [repos])

  const resolvedInitialSelection = useMemo<ReadonlySet<string>>(
    () =>
      getInitialTaskRepoSelection(
        eligibleRepos,
        pageData.preselectedRepoId,
        settings?.defaultRepoSelection
      ),
    [eligibleRepos, pageData.preselectedRepoId, settings?.defaultRepoSelection]
  )
  const [repoSelection, setRepoSelection] = useState<ReadonlySet<string>>(resolvedInitialSelection)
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
    const wasAll = repoSelection.size === prevCount && prevCount > 0
    const pruned = new Set<string>()
    for (const id of repoSelection) {
      if (eligibleIds.has(id)) {
        pruned.add(id)
      }
    }
    if (wasAll) {
      const allNow = new Set(taskPickerRepos.map((repo) => repo.id))
      if (!areStringSetsEqual(allNow, repoSelection)) {
        setRepoSelection(allNow)
      }
      return
    }
    if (pruned.size === 0 && eligibleIds.size === 0) {
      return
    }
    const normalized = normalizeTaskRepoSelection(eligibleRepos, pruned)
    if (!areStringSetsEqual(normalized, repoSelection)) {
      setRepoSelection(normalized)
    }
  }, [eligibleRepos, repoSelection, taskPickerRepos])
  const selectedRepos = useMemo(
    () => eligibleRepos.filter((r) => repoSelection.has(r.id)),
    [eligibleRepos, repoSelection]
  )

  // Reuse this provider-independent key while GitLab supplies no projectRef; adding one requires GitLab provider identity in the key.
  const repoSelectionKey = useMemo(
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
  const listOptions = useTaskPageListOptions({
    languageRevision,
    settings,
    preflightStatus,
    preflightStatusCurrent,
    linearConnected,
    selectedRepos
  })

  return {
    repoScope: {
      eligibleRepos,
      resolvedInitialSelection,
      repoSelection,
      setRepoSelection,
      taskPickerGroups,
      taskPickerRepos,
      selectedRepos,
      repoSelectionKey,
      primaryRepo
    },
    accountScope: {
      linearWorkspaces,
      selectedLinearWorkspaceId,
      selectedLinearWorkspace,
      jiraSites,
      selectedJiraSiteId,
      selectedJiraSite
    },
    listOptions
  }
}
