// One mounted Checks panel for the GitLab detail read-order tests: the real context state, timer
// and GitLab detail reader over panel state held the way the controller and composer hold it.

import {
  act,
  Suspense,
  startTransition,
  use,
  useCallback,
  useLayoutEffect,
  useState,
  type ReactNode,
  type SetStateAction
} from 'react'
import { createRoot } from 'react-dom/client'
import { vi } from 'vitest'
import type { PRCheckDetail } from '../../../../../shared/github/checks/check-types'
import type { PRComment } from '../../../../../shared/github/comments/comment-types'
import type {
  GitLabProjectRef,
  GitLabWorkItemDetails
} from '../../../../../shared/gitlab/gitlab-types'
import { useChecksPanelContextState } from './review-state/use-checks-panel-context-state'
import {
  useChecksPanelPolling,
  type ChecksPanelPollingInput
} from './refresh/use-checks-panel-polling'
import { refreshChecksPanelHostedReview } from './refresh/hosted-review-manual-refresh'
import type { ChecksPanelManualRefreshInput } from './refresh/manual-refresh-dependencies'
import { buildChecksPanelGitStatusContextKey } from './refresh/checks-panel-git-status-snapshot'
import {
  checksPanelAsyncResultKey,
  checksPanelHostedReviewAsyncResultKey,
  shouldCommitChecksPanelAsyncResult
} from './refresh/checks-panel-async-result-key'
import type { GitLabDetailReadOwner } from './refresh/gitlab-detail-read-owner'
import {
  clearReviewStores,
  fetchHostedReviewForBranch,
  fetchPRChecks,
  flushMicrotasks,
  noop,
  repoA,
  resetTransportFixture,
  testDouble,
  writes,
  type Route,
  type TransportCall
} from './checks-panel-gitlab-detail-read-data.test-fixture'
import { Callers, resetCallerFixture } from './checks-panel-gitlab-detail-read-callers.test-fixture'

type PanelRefs = {
  pollIntervalRef: { current: number }
  prevChecksRef: { current: string }
  asyncResultKeyRef: { current: string }
  gitLabProjectRefRef: { current: GitLabProjectRef | null }
  panelContextKeyRef: { current: string }
  refreshContextKeyRef: { current: string | null }
  refreshInFlightRef: { current: boolean }
  refreshRequestKeyRef: { current: string | null }
}

type PanelView = {
  checks: PRCheckDetail[] | null
  pipeline: PRCheckDetail | null
  checksError: string | null
  checksLoading: boolean
  comments: PRComment[] | null | undefined
  commentsError: string | null
  commentsLoading: boolean
  refs: PanelRefs
  readOwner: GitLabDetailReadOwner
  panelContextKey: string
  fetchGitLabDetails: ReturnType<typeof useChecksPanelPolling>['fetchGitLabDetails']
  manualRefreshModel: ChecksPanelManualRefreshInput
}
export let view: PanelView

// One mounted panel: the real context state, timer, and GitLab detail reader over panel state the
// way the controller and composer hold it; only the transports are doubles.
type GitLabDetailRead = ReturnType<typeof useChecksPanelPolling>['fetchGitLabDetails']

function Panel({
  route,
  onCommit,
  titleDraft = ''
}: {
  route: Route
  /** Runs in the commit's layout phase, before the panel's model ref catches up. */
  onCommit?: (read: GitLabDetailRead) => void
  titleDraft?: string
}): ReactNode {
  const repo = route.repo ?? repoA
  const [refs] = useState<PanelRefs>(() => ({
    pollIntervalRef: { current: 30_000 },
    prevChecksRef: { current: '' },
    asyncResultKeyRef: { current: '' },
    gitLabProjectRefRef: { current: null },
    panelContextKeyRef: { current: '' },
    refreshContextKeyRef: { current: null },
    refreshInFlightRef: { current: false },
    refreshRequestKeyRef: { current: null }
  }))
  const [checks, setChecksState] = useState<PRCheckDetail[] | null>(null)
  const [pipeline, setPipeline] = useState<PRCheckDetail | null>(null)
  const [checksError, setChecksErrorState] = useState<string | null>(null)
  const [checksLoading, setChecksLoadingState] = useState(false)
  const [commentsRead, setCommentsRead] = useState<{
    data: PRComment[] | null | undefined
    error: string | null
  }>({ data: undefined, error: null })
  const [commentsLoading, setCommentsLoadingState] = useState(false)
  const setChecks = useCallback(
    (next: PRCheckDetail[] | null, pipelineCheck: PRCheckDetail | null = null) => {
      writes.push('checks')
      setChecksErrorState(null)
      setChecksState(next)
      setPipeline(pipelineCheck)
    },
    []
  )
  const setChecksError = useCallback((error: SetStateAction<string | null>) => {
    writes.push('checksError')
    setChecksErrorState(error)
  }, [])
  const setChecksLoading = useCallback((value: SetStateAction<boolean>) => {
    writes.push(`checksLoading:${String(value)}`)
    setChecksLoadingState(value)
  }, [])
  const setComments = useCallback((next: SetStateAction<PRComment[]> | null | undefined) => {
    writes.push('comments')
    setCommentsRead((current) => {
      if (typeof next !== 'function') {
        return { data: next, error: null }
      }
      return { data: next(current.data ?? []), error: null }
    })
  }, [])
  const setCommentsError = useCallback((error: string | null) => {
    writes.push('commentsError')
    setCommentsRead((current) => (current.error === error ? current : { ...current, error }))
  }, [])
  const setCommentsLoading = useCallback((value: SetStateAction<boolean>) => {
    writes.push(`commentsLoading:${String(value)}`)
    setCommentsLoadingState(value)
  }, [])

  const activeWorktree = {
    id: route.worktreeId,
    path: `/fixture/${route.worktreeId}`,
    head: 'head-oid',
    pushTarget: route.pushTarget ?? undefined,
    linkedPR: route.linkedPR ?? null,
    suppressedGitHubPR: route.suppressedGitHubPR ?? null
  }
  const panelContextKey = buildChecksPanelGitStatusContextKey({
    repoId: repo.id,
    worktreeId: route.worktreeId,
    worktreePath: activeWorktree.path,
    branch: route.branch,
    linkedGitHubPR: route.linkedPR ?? null,
    runtimeEnvironmentId: null,
    repoConnectionId: repo.connectionId,
    localExecutionScope: repo.connectionId ? null : 'host',
    pushTarget: route.pushTarget ?? null
  })
  refs.panelContextKeyRef.current = panelContextKey
  const controller = {
    activeWorktree,
    activeWorktreeId: route.worktreeId,
    branch: route.branch,
    repo,
    settings: null,
    runtimeEnvironmentId: null,
    localExecutionScope: repo.connectionId ? null : 'host',
    ownerCopyHostId: route.copyHostId ?? null,
    panelContextKey,
    isPanelVisible: true,
    checksLoading,
    commentsLoading,
    fetchPRChecks,
    setChecks,
    setChecksError,
    setChecksLoading,
    setComments,
    setCommentsError,
    setCommentsLoading,
    ...refs,
    claimedCommentResolutionRef: { current: null },
    commentResolutionLaunchAcceptedRef: { current: false },
    conflictSummaryRefreshKeyRef: { current: null },
    createPrInFlightRef: { current: null },
    pendingCommentResolutionRef: { current: null },
    titleInputFocusTimerRef: { current: null },
    gitStatusSnapshotRetryTimerRef: { current: null },
    setAgentComposerState: noop,
    setCommentResolutionAckBusyNow: noop,
    setConflictDetailsRefreshing: noop,
    setCreatePrError: noop,
    setEditingTitle: noop,
    setEmptyRefreshing: noop,
    setGitStatusProbeErrorContextKey: noop,
    setGitStatusRefreshNonce: noop,
    setGitStatusSnapshot: noop,
    setHardRefreshError: noop,
    setHostedReviewCreationSnapshot: noop,
    setIsCreatingPr: noop,
    setIsPublishingBranch: noop,
    setIsRefreshing: noop,
    setTitleDraft: noop,
    setTitleSaving: noop
  }
  const context = useChecksPanelContextState(
    testDouble<Parameters<typeof useChecksPanelContextState>[0]>(controller)
  )
  // Same selected-request key the composer state writes during render.
  const { activeGitLabReview, hostedReviewCacheKey, prCacheKey, prNumber, pr } = context
  refs.asyncResultKeyRef.current = activeGitLabReview
    ? checksPanelHostedReviewAsyncResultKey(
        hostedReviewCacheKey,
        route.branch,
        activeGitLabReview.provider,
        activeGitLabReview.number,
        activeGitLabReview.gitlabProject,
        activeGitLabReview.headSha
      )
    : checksPanelAsyncResultKey(prCacheKey, route.branch, prNumber, pr?.prRepo, pr?.headSha)
  const isCurrentAsyncResult = useCallback(
    (requestKey: string) =>
      shouldCommitChecksPanelAsyncResult(refs.asyncResultKeyRef.current, requestKey),
    [refs]
  )
  const model = { ...controller, ...context, isCurrentAsyncResult }
  const { fetchGitLabDetails } = useChecksPanelPolling(testDouble<ChecksPanelPollingInput>(model))
  const manualRefreshModel = testDouble<ChecksPanelManualRefreshInput>({
    ...model,
    fetchGitLabDetails,
    fetchHostedReviewForBranch
  })
  useLayoutEffect(() => {
    onCommit?.(fetchGitLabDetails)
  })
  // Publish only committed renders: a discarded render must not show up here.
  useLayoutEffect(() => {
    view = {
      checks,
      pipeline,
      checksError,
      checksLoading,
      comments: commentsRead.data,
      commentsError: commentsRead.error,
      commentsLoading,
      refs,
      readOwner: context.gitLabDetailReadOwnerRef.current,
      panelContextKey,
      fetchGitLabDetails,
      manualRefreshModel
    }
  })
  return (
    <Callers
      model={{
        ...model,
        fetchGitLabDetails,
        activeWorktreePath: activeWorktree.path,
        activeWorktreePushTarget: activeWorktree.pushTarget
      }}
      titleDraft={titleDraft}
    />
  )
}

function Suspends({ promise }: { promise: Promise<void> }): null {
  use(promise)
  return null
}

export function App({
  route,
  hold,
  onCommit,
  titleDraft
}: {
  route: Route
  hold?: Promise<void>
  onCommit?: (read: GitLabDetailRead) => void
  titleDraft?: string
}): ReactNode {
  return (
    <Suspense fallback={null}>
      <Panel route={route} onCommit={onCommit} titleDraft={titleDraft} />
      {hold ? <Suspends promise={hold} /> : null}
    </Suspense>
  )
}

// Job rows are named "<stage>: <job>"; every fixture job runs in the test stage.
export const jobNames = (): string[] | undefined =>
  view.checks?.map((check) => check.name.replace(/^test: /, ''))
export const commentBodies = (): string[] | undefined =>
  view.comments?.map((comment) => comment.body)

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

export async function render(node: ReactNode): Promise<void> {
  await act(async () => root.render(node))
}

export async function tick(): Promise<void> {
  await act(async () => vi.advanceTimersByTimeAsync(0))
}

export async function settle(
  call: TransportCall,
  value: GitLabWorkItemDetails | null
): Promise<void> {
  await act(async () => {
    call.resolve(value)
    await flushMicrotasks()
  })
}

export async function fail(call: TransportCall, error: unknown): Promise<void> {
  await act(async () => {
    call.reject(error)
    await flushMicrotasks()
  })
}

/** The real Refresh path: the click's own card lookup, then a committing detail read. `done`
 *  settles with the click (wrapped, since an async function would otherwise wait on it). */
export async function clickRefresh(isCurrent?: () => boolean): Promise<{ done: Promise<unknown> }> {
  const contextKey = view.panelContextKey
  const panelRefs = view.refs
  let done: Promise<unknown> = Promise.resolve()
  await act(async () => {
    done = refreshChecksPanelHostedReview(
      view.manualRefreshModel,
      'gitlab',
      isCurrent ?? (() => panelRefs.panelContextKeyRef.current === contextKey)
    )
    await flushMicrotasks()
  })
  return { done }
}

/** The tab-entry caller's exact call: no override and no caller guard. */
export async function entryRead(): Promise<void> {
  await act(async () => {
    void view.fetchGitLabDetails()
  })
}

export function setUpReadOrderFixture(): void {
  vi.useFakeTimers()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  resetTransportFixture()
  resetCallerFixture()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
}

export function tearDownReadOrderFixture(): void {
  act(() => root.unmount())
  container.remove()
  clearReviewStores()
  vi.restoreAllMocks()
  vi.useRealTimers()
}

/** A real tab unmount: the panel and its read owner go away. */
export function unmountPanel(): void {
  act(() => root.unmount())
  root = createRoot(container)
}

/** A render React starts but never commits, because a sibling suspends inside a transition. */
export async function renderDiscarded(route: Route): Promise<void> {
  await act(async () => {
    startTransition(() => root.render(<App route={route} hold={new Promise<void>(noop)} />))
  })
}
