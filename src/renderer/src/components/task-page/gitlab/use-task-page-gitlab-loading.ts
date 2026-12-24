import type { TaskPageProviderMetadataModel } from '../use-task-page-provider-metadata'
import { useEffect, useRef } from 'react'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store'
import { knownUnreachableRuntimeHostError } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { GITLAB_WEB_RPC_METHODS } from '@/web/preload-api/gitlab/web-gitlab-routes'
import {
  gitLabApiFor,
  type GitLabCapabilityChecks
} from '@/runtime/repository-gitlab/gitlab-owner-api'
import { mapSettledWithConcurrency } from '../../../../../shared/concurrency/map-with-concurrency'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import { getTaskPageRepoSourceContext } from '../../../lib/work-items/task-repo-source-context'
import { isGitLabIssueFilter, isGitLabMRFilter } from '../task-page-source-context'
import { gitLabTaskRepoSelector } from './gitlab-task-repo-selector'
import { useTaskPageGitLabTodosLoading } from './use-task-page-gitlab-todos-loading'

// Leave headroom below the runtime RPC foreground concurrency of eight for sidebar and other callers.
export const GITLAB_TASK_FETCH_CONCURRENCY = 6

// Rows and errors belong to the query that loaded them, so a changed filter never shows the previous filter's rows.
export function gitLabListQueryKey(
  view: string,
  filter: string,
  involvement: string | null,
  reposKey: string,
  search: string
): string {
  return JSON.stringify([view, filter, view === 'mrs' ? involvement : null, reposKey, search])
}

type GitLabLoadingInput = Pick<
  TaskPageProviderMetadataModel,
  | 'selectedRepos'
  | 'selectedReposKey'
  | 'primaryRepo'
  | 'taskSource'
  | 'setGitlabItems'
  | 'setGitlabLoading'
  | 'setGitlabError'
  | 'gitlabReloads'
  | 'gitlabView'
  | 'setGitlabTodos'
  | 'setGitlabTodosLoading'
  | 'setGitlabTodosError'
  | 'activeGitlabFilter'
  | 'gitlabMRInvolvement'
  | 'appliedGitlabSearch'
  | 'gitlabItems'
  | 'gitlabError'
  | 'gitlabLoading'
  | 'displayedGitLabItems'
  | 'gitlabListQueryKey'
  | 'setGitlabListQueryKey'
  | 'unreachableTaskSourceHostIds'
  | 'unreachableTaskSourceHostKey'
  | 'recheckUnreachableTaskSourceHosts'
>

export function useTaskPageGitLabLoading<Model extends GitLabLoadingInput>(model: Model): Model {
  const {
    selectedRepos,
    selectedReposKey,
    taskSource,
    setGitlabItems,
    setGitlabLoading,
    setGitlabError,
    gitlabReloads: { user: gitlabRefreshNonce, itemsChanged: gitlabItemsChangedNonce },
    gitlabView,
    activeGitlabFilter,
    gitlabMRInvolvement,
    appliedGitlabSearch,
    gitlabItems,
    gitlabListQueryKey,
    setGitlabListQueryKey,
    unreachableTaskSourceHostIds,
    unreachableTaskSourceHostKey,
    recheckUnreachableTaskSourceHosts
  } = model
  const gitlabQuery = appliedGitlabSearch.trim()
  const currentListQueryKey = gitLabListQueryKey(
    gitlabView,
    activeGitlabFilter,
    gitlabMRInvolvement,
    selectedReposKey,
    gitlabQuery
  )
  // Filter chips also bump the nonce; only a bump with the same query is Refresh.
  const lastRefreshRef = useRef({ nonce: gitlabRefreshNonce, query: '' })
  // The list a settled read answered; a re-run from background state (a host probe) is no user act.
  const settledIntentRef = useRef<string | null>(null)
  // The user's entry into GitLab, held until a read for it settles: a re-run before then still wakes.
  const enteredRef = useRef(false)
  // Whether the last pass showed GitLab: only leaving it spends an entry, not a pass that never showed it.
  const shownRef = useRef(false)
  const lastItemsChangedRef = useRef(gitlabItemsChangedNonce)
  // Fetch issues and MRs separately so a failure stays scoped to its tab.
  useEffect(() => {
    // Consumed before any early return, so a Refresh that loads nothing here is never replayed later.
    const query = `${gitlabView}:${activeGitlabFilter ?? ''}:${gitlabMRInvolvement ?? ''}:${gitlabQuery}`
    const userRefresh =
      gitlabRefreshNonce !== lastRefreshRef.current.nonce && query === lastRefreshRef.current.query
    lastRefreshRef.current = { nonce: gitlabRefreshNonce, query }
    const itemsChanged = gitlabItemsChangedNonce !== lastItemsChangedRef.current
    lastItemsChangedRef.current = gitlabItemsChangedNonce
    // A stopped distro refuses this passive reload, so its repo keeps the rows it had.
    const keptItems = itemsChanged && gitlabListQueryKey === currentListQueryKey ? gitlabItems : []
    if (taskSource !== 'gitlab') {
      // Coming back to GitLab opens the list again, but only the user's entry may wake (E9).
      // An entry made while GitLab already showed is spent here, so a flap back is no user act.
      // One into a GitLab the page never showed is left for the source it falls back to.
      if (shownRef.current) {
        useAppStore.getState().consumeTaskOpenAct('gitlab')
      }
      shownRef.current = false
      settledIntentRef.current = null
      enteredRef.current = false
      return
    }
    shownRef.current = true
    if (gitlabView === 'todos') {
      // Coming back from todos is the user's tab click: the list it opens is a user act.
      settledIntentRef.current = ''
      return
    }
    // Spent before any early return, so a later flap back into GitLab is no user act.
    if (useAppStore.getState().consumeTaskOpenAct('gitlab') === 'gitlab') {
      enteredRef.current = true
    }
    const entered = enteredRef.current
    const activeIssueFilter =
      gitlabView === 'issues' && isGitLabIssueFilter(activeGitlabFilter) ? activeGitlabFilter : null
    const activeMRFilter =
      gitlabView === 'mrs' && isGitLabMRFilter(activeGitlabFilter) ? activeGitlabFilter : null
    if (
      (gitlabView === 'issues' && !activeIssueFilter) ||
      (gitlabView === 'mrs' && !activeMRFilter)
    ) {
      enteredRef.current = false
      return
    }
    // Exclude folder workspaces without project remotes; read each repo on the host holding its GitLab sign-in.
    const eligibleRepos = selectedRepos
    if (eligibleRepos.length === 0) {
      // An entry with nothing to read is spent, so a repo arriving later is no user act.
      enteredRef.current = false
      setGitlabItems([])
      setGitlabListQueryKey(currentListQueryKey)
      setGitlabLoading(false)
      setGitlabError(null)
      return
    }
    let stale = false
    // A Refresh, or opening, searching or picking one repo's list, may start a stopped WSL distro (E9).
    // Keyed on the user's picks: a repo added, removed or rewritten elsewhere is no act here.
    const intent = JSON.stringify([query, useAppStore.getState().taskRepoPickNonce])
    // A list restored at launch or flipped in by a stale preflight shows as it stands.
    if (settledIntentRef.current === null && !entered) {
      settledIntentRef.current = intent
    }
    const userAct = userRefresh || settledIntentRef.current !== intent
    const wake =
      userRefresh || (userAct && eligibleRepos.length === 1) ? { wakeWslDistro: true } : {}
    // One answer per runtime and capability for this refresh, so N projects on one server probe it once.
    const capabilityChecks: GitLabCapabilityChecks = new Map()
    setGitlabLoading(true)
    setGitlabError(null)
    const fetchItems =
      gitlabView === 'issues'
        ? (repo: (typeof eligibleRepos)[0]) => {
            const isAssignedToMe = activeIssueFilter === 'assigned-to-me'
            const selector = gitLabTaskRepoSelector(repo)
            return gitLabApiFor(selector, { capabilityChecks })
              .listIssues({
                ...selector,
                state: 'opened',
                assignee: isAssignedToMe ? '@me' : undefined,
                limit: 50,
                ...(gitlabQuery ? { query: gitlabQuery } : {}),
                ...wake
              })
              .then((result) => {
                const typed = result as {
                  items: GitLabWorkItem[]
                  error?: {
                    type?: string
                    message: string
                  }
                }
                // Non-GitLab repos in mixed selections return not_found; omit them without a false failure banner.
                const error = typed.error?.type === 'not_found' ? undefined : typed.error
                return {
                  repo,
                  items: typed.items,
                  error
                }
              })
          }
        : (repo: (typeof eligibleRepos)[0]) => {
            const selector = gitLabTaskRepoSelector(repo)
            return gitLabApiFor(selector, { capabilityChecks })
              .listMRs({
                ...selector,
                state: activeMRFilter ?? 'opened',
                ...(gitlabMRInvolvement ? { involvement: gitlabMRInvolvement } : {}),
                page: 1,
                perPage: 50,
                ...(gitlabQuery ? { query: gitlabQuery } : {}),
                ...wake
              })
              .then((result) => {
                const typed = result as {
                  items: GitLabWorkItem[]
                  error?: {
                    type?: string
                    message: string
                  }
                }
                const error = typed.error?.type === 'not_found' ? undefined : typed.error
                return {
                  repo,
                  items: typed.items,
                  error
                }
              })
          }
    recheckUnreachableTaskSourceHosts(userRefresh ? { force: true } : undefined)
    const isOnUnreachableHost = (repo: Repo): boolean => {
      const hostId = getTaskPageRepoSourceContext(repo, 'gitlab')?.hostId
      return hostId !== undefined && unreachableTaskSourceHostIds.has(hostId)
    }
    void mapSettledWithConcurrency(eligibleRepos, GITLAB_TASK_FETCH_CONCURRENCY, (repo) =>
      // Why: a stale selection's results are discarded below, so skip the repos not yet started.
      stale
        ? Promise.resolve({ repo, items: [], error: undefined })
        : isOnUnreachableHost(repo)
          ? Promise.reject(
              knownUnreachableRuntimeHostError(
                gitlabView === 'issues'
                  ? GITLAB_WEB_RPC_METHODS.listIssues
                  : GITLAB_WEB_RPC_METHODS.listMRs
              )
            )
          : fetchItems(repo)
    )
      .then((results) => {
        if (stale) {
          return
        }
        const merged: GitLabWorkItem[] = []
        const errs: string[] = []
        for (const [index, r] of results.entries()) {
          const repo = eligibleRepos[index]
          // Why the host: a twin's two rows share the id, so only the stamp names the row that answered.
          const repoHostId = getRepoExecutionHostId(repo)
          if (r.status !== 'fulfilled' || r.value.error) {
            merged.push(
              ...keptItems.filter((i) => i.repoId === repo.id && i.repoHostId === repoHostId)
            )
          }
          if (r.status !== 'fulfilled') {
            errs.push(
              readIpcErrorDetail(r.reason) ??
                translate(
                  'auto.components.TaskPage.gitlabLoadFailed',
                  'Could not load GitLab work items. Refresh to try again.'
                )
            )
            continue
          }
          for (const item of r.value.items) {
            merged.push({
              ...item,
              repoId: repo.id,
              repoHostId
            })
          }
          if (r.value.error) {
            errs.push(r.value.error.message)
          }
        }
        merged.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
        setGitlabItems(merged)
        setGitlabListQueryKey(currentListQueryKey)
        // Show failures only when no usable rows remain; mixed selections may include non-GitLab repos.
        if (errs.length > 0 && merged.length === 0) {
          setGitlabError(errs[0])
        }
      })
      .finally(() => {
        if (!stale) {
          settledIntentRef.current = intent
          enteredRef.current = false
          setGitlabLoading(false)
        }
      })
    return () => {
      stale = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- selectedReposKey covers every selectedRepos field read above (see its GitHub-scoped-context note); keying off the array ref would re-run on every parent render.
  }, [
    taskSource,
    gitlabView,
    activeGitlabFilter,
    gitlabMRInvolvement,
    gitlabQuery,
    gitlabRefreshNonce,
    gitlabItemsChangedNonce,
    selectedReposKey,
    unreachableTaskSourceHostKey,
    setGitlabError,
    setGitlabItems,
    setGitlabLoading,
    setGitlabListQueryKey
  ])

  useTaskPageGitLabTodosLoading(model)
  if (gitlabView !== 'todos' && gitlabListQueryKey !== currentListQueryKey) {
    model.gitlabItems = []
    model.displayedGitLabItems = []
    model.gitlabError = null
    model.gitlabLoading = true
  }
  return model
}
