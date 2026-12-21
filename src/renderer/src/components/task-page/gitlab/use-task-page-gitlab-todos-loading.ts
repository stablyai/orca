import { useEffect, useEffectEvent, useRef } from 'react'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { GitLabTodo } from '../../../../../shared/gitlab/gitlab-types'
import type { TaskPageProviderMetadataModel } from '../use-task-page-provider-metadata'
import { gitLabTaskRepoSelector } from './gitlab-task-repo-selector'

type GitLabTodosLoadingInput = Pick<
  TaskPageProviderMetadataModel,
  | 'taskSource'
  | 'gitlabView'
  | 'gitlabRefreshNonce'
  | 'primaryRepo'
  | 'setGitlabTodos'
  | 'setGitlabTodosLoading'
  | 'setGitlabTodosError'
>

/** Todos are user-scoped and ignore repo/chip filters, so they load on their own. */
export function useTaskPageGitLabTodosLoading({
  taskSource,
  gitlabView,
  gitlabRefreshNonce,
  primaryRepo,
  setGitlabTodos,
  setGitlabTodosLoading,
  setGitlabTodosError
}: GitLabTodosLoadingInput): void {
  // A rewritten repo row is a new object; only its identity re-reads todos.
  const primaryRepoKey = primaryRepo
    ? JSON.stringify([primaryRepo.id, getRepoExecutionHostId(primaryRepo), primaryRepo.path])
    : null
  const readPrimaryRepo = useEffectEvent(() => primaryRepo)
  // The act a settled read answered: entering the view or a Refresh may start a stopped distro (E9).
  const settledAct = useRef<{ inTodos: boolean; nonce: number }>({ inTodos: false, nonce: 0 })
  useEffect(() => {
    if (taskSource !== 'gitlab' || gitlabView !== 'todos') {
      settledAct.current = { ...settledAct.current, inTodos: false }
      return
    }
    const repo = readPrimaryRepo()
    if (!repo?.path) {
      setGitlabTodos([])
      setGitlabTodosError(null)
      setGitlabTodosLoading(false)
      return
    }
    const userAct = !settledAct.current.inTodos || settledAct.current.nonce !== gitlabRefreshNonce
    let stale = false
    setGitlabTodosLoading(true)
    setGitlabTodosError(null)
    const selector = gitLabTaskRepoSelector(repo)
    void gitLabApiFor(selector)
      .todos({ ...selector, ...(userAct ? { wakeWslDistro: true } : {}) })
      .then((todos) => {
        if (!stale) {
          setGitlabTodos(todos as GitLabTodo[])
        }
      })
      .catch((error: unknown) => {
        if (!stale) {
          setGitlabTodos([])
          setGitlabTodosError(
            readIpcErrorDetail(error) ??
              translate(
                'auto.components.TaskPage.gitlabLoadFailed',
                'Could not load GitLab work items. Refresh to try again.'
              )
          )
        }
      })
      .finally(() => {
        if (!stale) {
          settledAct.current = { inTodos: true, nonce: gitlabRefreshNonce }
          setGitlabTodosLoading(false)
        }
      })
    return () => {
      stale = true
    }
  }, [
    taskSource,
    gitlabView,
    gitlabRefreshNonce,
    primaryRepoKey,
    setGitlabTodos,
    setGitlabTodosError,
    setGitlabTodosLoading
  ])
}
