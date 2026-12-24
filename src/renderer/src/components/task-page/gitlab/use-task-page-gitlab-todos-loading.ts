import { useEffect, useEffectEvent, useRef } from 'react'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { GitLabTodo } from '../../../../../shared/gitlab/gitlab-types'
import type { TaskPageProviderMetadataModel } from '../use-task-page-provider-metadata'
import { gitLabTaskRepoSelector } from './gitlab-task-repo-selector'

type GitLabTodosLoadingInput = Pick<
  TaskPageProviderMetadataModel,
  | 'taskSource'
  | 'gitlabView'
  | 'gitlabReloads'
  | 'primaryRepo'
  | 'setGitlabTodos'
  | 'setGitlabTodosLoading'
  | 'setGitlabTodosError'
>

/** Todos are user-scoped and ignore repo/chip filters, so they load on their own. */
export function useTaskPageGitLabTodosLoading({
  taskSource,
  gitlabView,
  gitlabReloads: { user: gitlabRefreshNonce, itemsChanged: gitlabItemsChangedNonce },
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
  // `inGitLab`: a GitLab tab already showed here, so switching to todos is the user's tab click.
  const settledAct = useRef({ inTodos: false, inGitLab: false, nonce: gitlabRefreshNonce })
  // The user's entry into todos, held until a todos read settles: a re-run before then still wakes.
  const enteredRef = useRef(false)
  // Whether the last pass showed GitLab: only leaving it spends an entry, not a pass that never showed it.
  const shownRef = useRef(false)
  useEffect(() => {
    if (taskSource !== 'gitlab') {
      // An entry made while GitLab already showed is spent here, so a flap back is no user act.
      if (shownRef.current) {
        useAppStore.getState().consumeTaskOpenAct('gitlab')
      }
      shownRef.current = false
      settledAct.current = { ...settledAct.current, inTodos: false, inGitLab: false }
      enteredRef.current = false
      return
    }
    shownRef.current = true
    if (gitlabView !== 'todos') {
      settledAct.current = { ...settledAct.current, inTodos: false, inGitLab: true }
      enteredRef.current = false
      return
    }
    // Only the user's entry into GitLab todos, not a launch restore or a stale preflight's flip.
    if (useAppStore.getState().consumeTaskOpenAct('gitlab') === 'gitlab') {
      enteredRef.current = true
    }
    const entered = enteredRef.current
    const repo = readPrimaryRepo()
    if (!repo?.path) {
      // An entry with nothing to read is spent, so a repo arriving later is no user act.
      settledAct.current = { inTodos: true, inGitLab: true, nonce: gitlabRefreshNonce }
      enteredRef.current = false
      setGitlabTodos([])
      setGitlabTodosError(null)
      setGitlabTodosLoading(false)
      return
    }
    const userAct =
      settledAct.current.nonce !== gitlabRefreshNonce ||
      (!settledAct.current.inTodos && (entered || settledAct.current.inGitLab))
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
          settledAct.current = { inTodos: true, inGitLab: true, nonce: gitlabRefreshNonce }
          enteredRef.current = false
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
    gitlabItemsChangedNonce,
    primaryRepoKey,
    setGitlabTodos,
    setGitlabTodosError,
    setGitlabTodosLoading
  ])
}
