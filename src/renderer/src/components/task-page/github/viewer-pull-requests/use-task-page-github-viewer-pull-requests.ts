import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { getWorkItemRepo } from '@/lib/work-items/work-item-repo-row'
import {
  getGitHubSourceTarget,
  getGitHubWorkItemRequestContext,
  listGitHubViewerPullRequestsForRepo
} from '@/store/github/work-items/work-item-routing'
import { getTaskPageRepoSourceContext } from '../../../../lib/work-items/task-repo-source-context'
import { deriveTaskPagePRCheckSummary } from '../../task-page-pr-check-summary'
import { isViewerPullRequestQuery } from '../../../../../../shared/github/work-items/viewer-pull-requests'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { TaskPageGitHubQuietRefreshModel } from '../refresh/use-task-page-github-quiet-refresh'
import { parseTaskQuery } from '../../../../../../shared/work-items/task-query'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  mergeViewerPullRequestRows,
  planViewerPullRequestAccounts,
  type ViewerPullRequestAccount,
  type ViewerPullRequestAccountPage,
  type ViewerPullRequestAccountPlan
} from './viewer-pull-request-accounts'

export const VIEWER_PULL_REQUEST_PAGE_SIZE = 50

export type ViewerPullRequestFailure = {
  key: string
  host: string
  login: string | null
  message: string
}

export type ViewerPullRequestListState = {
  requestKey: string
  /** Loaded pages; null marks a page not fetched yet. */
  pages: (GitHubWorkItem[] | null)[]
  currentPage: number
  hasMore: boolean
  loading: boolean
  loadingPage: number | null
  failures: ViewerPullRequestFailure[]
  /** Every account failed, so the list cannot claim to be empty. */
  failedEverywhere: boolean
  /** No added project resolved to a GitHub account to search as. */
  noAccounts: boolean
}

export type ViewerPullRequestList = ViewerPullRequestListState & {
  active: boolean
  /** The query names the viewer as author or requested reviewer, so it is safe to run unscoped. */
  queryAnchored: boolean
  items: GitHubWorkItem[]
  showPage: (page: number) => void
  loadChecks: (item: GitHubWorkItem) => void
}

const IDLE_STATE: ViewerPullRequestListState = {
  requestKey: '',
  pages: [],
  currentPage: 0,
  hasMore: false,
  loading: false,
  loadingPage: null,
  failures: [],
  failedEverywhere: false,
  noAccounts: false
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function searchViewerPullRequestPage(args: {
  plan: ViewerPullRequestAccountPlan
  query: string
  page: number
  noCache: boolean
  unreachableHostIds: ReadonlySet<string>
}): Promise<{ items: GitHubWorkItem[]; hasMore: boolean; failures: ViewerPullRequestFailure[] }> {
  const state = useAppStore.getState()
  const failures: ViewerPullRequestFailure[] = []
  const pages: ViewerPullRequestAccountPage[] = []
  const fail = (account: ViewerPullRequestAccount, message: string): void => {
    failures.push({ key: account.key, host: account.host, login: account.login, message })
  }
  await Promise.all(
    args.plan.accounts.map(async (account) => {
      const sourceContext = getTaskPageRepoSourceContext(account.repo, 'github')
      if (sourceContext && args.unreachableHostIds.has(sourceContext.hostId)) {
        fail(
          account,
          translate(
            'auto.components.TaskPage.viewerSearchHostUnreachable',
            'The server is unreachable.'
          )
        )
        return
      }
      try {
        const context = getGitHubWorkItemRequestContext(
          state,
          getGitHubSourceTarget(state, account.repo, sourceContext),
          account.repo.id,
          account.repo.path,
          sourceContext
        )
        const result = await listGitHubViewerPullRequestsForRepo(context, {
          query: args.query,
          limit: VIEWER_PULL_REQUEST_PAGE_SIZE,
          page: args.page + 1,
          ...(args.noCache ? { noCache: true, wakeWslDistro: true } : {})
        })
        pages.push({ account, result })
      } catch (error) {
        console.warn(`[viewerPullRequests] ${account.host} failed:`, error)
        fail(account, errorMessage(error))
      }
    })
  )
  return {
    items: mergeViewerPullRequestRows(pages, args.plan.projectsBySlug),
    hasMore: pages.some(({ result }) => result.items.length >= VIEWER_PULL_REQUEST_PAGE_SIZE),
    failures
  }
}

/** The All of GitHub pull request list: one search per account, merged, with its own pages. */
export function useTaskPageGitHubViewerPullRequests(model: TaskPageGitHubQuietRefreshModel) {
  const {
    githubAllOfGitHubActive,
    eligibleRepos,
    appliedTaskSearch,
    taskRefreshNonce,
    taskResumeApplied,
    unreachableTaskSourceHostIds
  } = model
  const query = appliedTaskSearch.trim()
  const viewerQueryAnchored = useMemo(
    () => isViewerPullRequestQuery(parseTaskQuery(query)),
    [query]
  )
  // Repo fields that pick the searching account; display-only edits must not refetch.
  const accountSourcesKey = useMemo(
    () =>
      JSON.stringify(
        eligibleRepos.map((repo) => [
          repo.id,
          repo.path,
          getRepoExecutionHostId(repo),
          repo.ghAccount?.host ?? null,
          repo.ghAccount?.user ?? null
        ])
      ),
    [eligibleRepos]
  )
  const requestKey = JSON.stringify([query, accountSourcesKey])
  const [state, setState] = useState<ViewerPullRequestListState>(IDLE_STATE)
  const generationRef = useRef(0)
  const planRef = useRef<{ key: string; plan: Promise<ViewerPullRequestAccountPlan> } | null>(null)
  const lastRefreshNonceRef = useRef(taskRefreshNonce)
  const checkReadsRef = useRef(new Set<string>())
  // Fresh repo arrays arrive on unrelated store changes; the account key decides when to search again.
  const eligibleReposRef = useRef(eligibleRepos)
  const unreachableRef = useRef(unreachableTaskSourceHostIds)
  useLayoutEffect(() => {
    eligibleReposRef.current = eligibleRepos
    unreachableRef.current = unreachableTaskSourceHostIds
  })

  const planFor = useCallback(
    (refresh: boolean): Promise<ViewerPullRequestAccountPlan> => {
      if (refresh || planRef.current?.key !== accountSourcesKey) {
        planRef.current = {
          key: accountSourcesKey,
          plan: planViewerPullRequestAccounts(eligibleReposRef.current)
        }
      }
      return planRef.current.plan
    },
    [accountSourcesKey]
  )

  const loadPage = useCallback(
    async (page: number, options: { refresh: boolean }) => {
      const generation = ++generationRef.current
      if (options.refresh) {
        checkReadsRef.current.clear()
      }
      setState((current) => ({
        ...(current.requestKey === requestKey ? current : { ...IDLE_STATE, requestKey }),
        loading: true,
        loadingPage: page
      }))
      let plan: ViewerPullRequestAccountPlan
      let result: Awaited<ReturnType<typeof searchViewerPullRequestPage>>
      try {
        plan = await planFor(options.refresh)
        result = await searchViewerPullRequestPage({
          plan,
          query,
          page,
          noCache: options.refresh,
          unreachableHostIds: unreachableRef.current
        })
      } catch (error) {
        if (generation === generationRef.current) {
          setState((current) => ({
            ...current,
            loading: false,
            loadingPage: null,
            failures: [{ key: 'all', host: '', login: null, message: errorMessage(error) }],
            failedEverywhere: true
          }))
        }
        return
      }
      if (generation !== generationRef.current) {
        return
      }
      setState((current) => {
        const base = current.requestKey === requestKey ? current : { ...IDLE_STATE, requestKey }
        return {
          ...base,
          // Pages load in order, so every earlier page is already in place.
          pages:
            page === 0
              ? [result.items]
              : [...base.pages.slice(0, page), result.items, ...base.pages.slice(page + 1)],
          currentPage: page,
          hasMore: result.hasMore,
          loading: false,
          loadingPage: null,
          failures: result.failures,
          failedEverywhere:
            plan.accounts.length > 0 && result.failures.length === plan.accounts.length,
          noAccounts: plan.accounts.length === 0
        }
      })
    },
    [planFor, query, requestKey]
  )

  useEffect(() => {
    if (!githubAllOfGitHubActive || !taskResumeApplied || !viewerQueryAnchored) {
      generationRef.current += 1
      return
    }
    const refresh = lastRefreshNonceRef.current !== taskRefreshNonce
    lastRefreshNonceRef.current = taskRefreshNonce
    void loadPage(0, { refresh })
  }, [githubAllOfGitHubActive, loadPage, taskRefreshNonce, taskResumeApplied, viewerQueryAnchored])

  const showViewerPage = useCallback(
    (page: number) => {
      if (state.pages[page]) {
        setState((current) => ({ ...current, currentPage: page }))
        return
      }
      void loadPage(page, { refresh: false })
    },
    [loadPage, state.pages]
  )

  // Rows of added projects read their checks through that project, like the project list.
  const loadViewerPullRequestChecks = useCallback((item: GitHubWorkItem) => {
    const appState = useAppStore.getState()
    const repo = item.repoId ? getWorkItemRepo(appState.repos, item) : undefined
    const readKey = `${item.url}\0${item.headSha ?? ''}`
    if (!repo || item.checksSummary || checkReadsRef.current.has(readKey)) {
      return
    }
    checkReadsRef.current.add(readKey)
    void appState
      .fetchPRChecks(repo.path, item.number, item.branchName, item.headSha, item.prRepo ?? null, {
        repoId: repo.id,
        sourceContext: getTaskPageRepoSourceContext(repo, 'github')
      })
      .then((checks) => {
        const checksSummary = deriveTaskPagePRCheckSummary(checks)
        setState((current) => ({
          ...current,
          pages: current.pages.map(
            (page) =>
              page?.map((row) =>
                row.url === item.url && row.headSha === item.headSha
                  ? { ...row, checksSummary }
                  : row
              ) ?? null
          )
        }))
      })
      .catch(() => {})
  }, [])

  const current = state.requestKey === requestKey ? state : { ...IDLE_STATE, requestKey }
  const viewerPullRequests: ViewerPullRequestList = {
    ...current,
    active: githubAllOfGitHubActive,
    queryAnchored: viewerQueryAnchored,
    items: current.pages[current.currentPage] ?? [],
    showPage: showViewerPage,
    loadChecks: loadViewerPullRequestChecks
  }
  return { ...model, viewerPullRequests }
}
export type TaskPageGitHubViewerPullRequestsModel = ReturnType<
  typeof useTaskPageGitHubViewerPullRequests
>
