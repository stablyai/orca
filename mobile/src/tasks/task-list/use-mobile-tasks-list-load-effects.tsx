import { useEffect } from 'react'
import { scopeGitHubTaskSearch } from '../../../../src/shared/work-items/task-github-search'
import { translate } from '../../i18n/mobile-i18n'
import type { TaskPaginationActionsModel } from './use-mobile-tasks-task-pagination-actions'

/** Applies the typed search and loads what the list shows. */
export function useMobileTasksListLoadEffects(
  model: Pick<
    TaskPaginationActionsModel,
    | 'appliedQuery'
    | 'connectedSources'
    | 'connState'
    | 'githubKind'
    | 'linearFilter'
    | 'loadLinearContext'
    | 'loadTasks'
    | 'persistTaskResumeState'
    | 'provider'
    | 'query'
    | 'repoListEnsureLoaded'
    | 'setAppliedQuery'
    | 'setError'
    | 'taskStateHydrated'
    | 'tasksSupported'
    | 'taskUiReady'
  >
): void {
  const {
    appliedQuery,
    connectedSources,
    connState,
    githubKind,
    linearFilter,
    loadLinearContext,
    loadTasks,
    persistTaskResumeState,
    provider,
    query,
    repoListEnsureLoaded,
    setAppliedQuery,
    setError,
    taskStateHydrated,
    tasksSupported,
    taskUiReady
  } = model
  useEffect(() => {
    if (!taskStateHydrated) {
      return
    }
    const timer = setTimeout(() => {
      setAppliedQuery(
        provider === 'github' ? scopeGitHubTaskSearch(query, githubKind) : query.trim()
      )
    }, 300)
    return () => clearTimeout(timer)
  }, [githubKind, provider, query, taskStateHydrated])

  useEffect(() => {
    if (!taskUiReady || provider !== 'linear') {
      return
    }
    persistTaskResumeState({
      linearPreset: linearFilter,
      linearQuery: appliedQuery.trim()
    })
  }, [appliedQuery, linearFilter, persistTaskResumeState, provider, taskUiReady])

  // Repos load beside the hydration reads, so the first list read waits on one round trip, not two.
  useEffect(() => {
    if (tasksSupported) {
      void repoListEnsureLoaded().catch(() => {})
    }
  }, [repoListEnsureLoaded, tasksSupported])

  useEffect(() => {
    if (connState !== 'connected' || !taskStateHydrated) {
      return
    }
    void loadTasks()
  }, [connState, loadTasks, taskStateHydrated])

  const listsLinear = connectedSources.includes('linear')
  useEffect(() => {
    if (!taskStateHydrated || !listsLinear) {
      return
    }
    void loadLinearContext().catch((err) => {
      setError(
        err instanceof Error
          ? err.message
          : translate('tasks.listErrors.loadLinearContextFailed', 'Failed to load Linear context')
      )
    })
  }, [listsLinear, loadLinearContext, taskStateHydrated])
}
