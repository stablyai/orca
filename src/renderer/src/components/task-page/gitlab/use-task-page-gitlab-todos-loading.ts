import type { TaskPageGroups } from '../task-page-groups'
import { useEffect, useEffectEvent, useRef } from 'react'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import type { GitLabTodo } from '#shared/gitlab/gitlab-types'
import { gitLabTaskRepoSelector } from './gitlab-task-repo-selector'

/** Todos are user-scoped and ignore repo/chip filters, so they load on their own. */
export function useTaskPageGitLabTodosLoading(
  groups: Pick<TaskPageGroups, 'repoScope' | 'sourceState' | 'gitlabTodoList' | 'gitlabPage'>
): void {
  const { primaryRepo } = groups.repoScope
  const { taskSource } = groups.sourceState
  const { gitlabTodosRepoKey, setGitlabTodosState } = groups.gitlabTodoList
  const {
    gitlabView,
    gitlabReloads: { user: gitlabRefreshNonce, itemsChanged: gitlabItemsChangedNonce }
  } = groups.gitlabPage
  const readPrimaryRepo = useEffectEvent(() => primaryRepo)
  // The act a settled read answered: entering the view or a Refresh may start a stopped distro.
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
    if (!repo || gitlabTodosRepoKey === null) {
      // An entry with nothing to read is spent, so a repo arriving later is no user act.
      settledAct.current = { inTodos: true, inGitLab: true, nonce: gitlabRefreshNonce }
      enteredRef.current = false
      setGitlabTodosState(null)
      return
    }
    const userAct =
      settledAct.current.nonce !== gitlabRefreshNonce ||
      (!settledAct.current.inTodos && (entered || settledAct.current.inGitLab))
    let stale = false
    setGitlabTodosState((previous) => ({
      repoKey: gitlabTodosRepoKey,
      todos: previous?.repoKey === gitlabTodosRepoKey ? previous.todos : [],
      loading: true,
      error: null
    }))
    const selector = gitLabTaskRepoSelector(repo)
    void gitLabApiFor(selector)
      .todos({ ...selector, ...(userAct ? { wakeWslDistro: true } : {}) })
      .then((todos) => {
        if (!stale) {
          setGitlabTodosState({
            repoKey: gitlabTodosRepoKey,
            todos: todos as GitLabTodo[],
            loading: false,
            error: null
          })
        }
      })
      .catch((error: unknown) => {
        if (!stale) {
          setGitlabTodosState({
            repoKey: gitlabTodosRepoKey,
            todos: [],
            loading: false,
            error:
              readIpcErrorDetail(error) ??
              translate(
                'auto.components.TaskPage.gitlabLoadFailed',
                'Could not load GitLab work items. Refresh to try again.'
              )
          })
        }
      })
      .finally(() => {
        if (!stale) {
          settledAct.current = { inTodos: true, inGitLab: true, nonce: gitlabRefreshNonce }
          enteredRef.current = false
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
    gitlabTodosRepoKey,
    setGitlabTodosState
  ])
}
