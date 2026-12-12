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
  /** The shown page's failed searches. */
  failures: ViewerPullRequestFailure[]
  /** Each loaded page's failed searches; a page that missed an account is never served from cache. */
  pageFailures: ViewerPullRequestFailure[][]
  /** No added project resolved to a GitHub account to search as. */
  noAccounts: boolean
}

export type ViewerPullRequestList = Omit<ViewerPullRequestListState, 'pageFailures'> & {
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
  pageFailures: [],
  noAccounts: false
}

// Pages load in order, so every earlier page is already in place.
function placePage<T>(pages: T[], page: number, value: T): T[] {
  return page === 0 ? [value] : [...pages.slice(0, page), value, ...pages.slice(page + 1)]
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
            failures: [{ key: 'all', host: '', login: null, message: errorMessage(error) }]
          }))
        }
        return
      }
      if (generation !== generationRef.current) {
        return
      }
      if (page === 0) {
        // Page zero replaces every row, so earlier check reads no longer describe what is shown.
        checkReadsRef.current.clear()
      }
      setState((current) => {
        const base = current.requestKey === requestKey ? current : { ...IDLE_STATE, requestKey }
        // A loaded page picked while this one loaded keeps the view.
        const currentPage = page === 0 || base.loadingPage === page ? page : base.currentPage
        return {
          ...base,
          pages: placePage(base.pages, page, result.items),
          pageFailures: placePage(base.pageFailures, page, result.failures),
          currentPage,
          // Only the last loaded page knows whether more follow; a retried earlier page does not.
          hasMore: page === 0 || page >= base.pages.length - 1 ? result.hasMore : base.hasMore,
          loading: false,
          loadingPage: null,
          failures: currentPage === page ? result.failures : base.failures,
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
      // A page that missed an account searches again rather than pass off its rows as complete.
      if (state.pages[page] && state.pageFailures[page]?.length === 0) {
        setState((current) => ({ ...current, currentPage: page, loadingPage: null, failures: [] }))
        return
      }
      void loadPage(page, { refresh: false })
    },
    [loadPage, state.pageFailures, state.pages]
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
