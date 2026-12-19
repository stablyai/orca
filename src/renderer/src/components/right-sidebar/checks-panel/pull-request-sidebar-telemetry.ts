import React, { createContext, useContext } from 'react'
import { track } from '@/diagnostics/telemetry/telemetry'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { isGitHubPRSuppressed } from '../../../../../shared/worktree/hosted-review/github-pr-suppression'
import type { EventProps } from '../../../../../shared/telemetry/telemetry-event-classification'
import { getActivePullRequestTabState } from './status/active-checks-status'

export type PullRequestPageSurface = EventProps<'pull_request_page_opened'>['surface']
export type PullRequestPageOpenSource = EventProps<'pull_request_page_opened'>['source']
export type PullRequestPageOpenProvider = EventProps<'pull_request_page_opened'>['provider']
export type PullRequestPageAction = EventProps<'pull_request_page_action'>['action']
export type PullRequestPageActionProvider = EventProps<'pull_request_page_action'>['provider']
export type PullRequestPageActionPlacement = NonNullable<
  EventProps<'pull_request_page_action'>['placement']
>
export type PullRequestPageActionDetail = NonNullable<
  EventProps<'pull_request_page_action'>['detail']
>

const PullRequestSurfaceContext = createContext<PullRequestPageSurface>('sidebar')

export function PullRequestSurfaceProvider({
  surface,
  children
}: {
  surface: PullRequestPageSurface
  children: React.ReactNode
}): React.JSX.Element {
  return React.createElement(PullRequestSurfaceContext.Provider, { value: surface }, children)
}

export function usePullRequestSurface(): PullRequestPageSurface {
  return useContext(PullRequestSurfaceContext)
}

export function toPullRequestTelemetryProvider(
  provider: string | null | undefined
): PullRequestPageActionProvider {
  if (provider === 'github' || provider === 'gitlab') {
    return provider
  }
  return 'other'
}

export function toPullRequestOpenProvider(
  provider: string | null | undefined
): PullRequestPageOpenProvider {
  if (!provider) {
    return 'none'
  }
  return toPullRequestTelemetryProvider(provider)
}

type PullRequestOpenSnapshotState = Pick<
  AppState,
  'activeWorktreeId' | 'worktreesByRepo' | 'repos' | 'prCache'
> &
  Partial<Pick<AppState, 'settings' | 'hostedReviewCache'>>

export function resolvePullRequestOpenSnapshot(
  state: PullRequestOpenSnapshotState,
  worktreeId: string | null = state.activeWorktreeId
): Pick<EventProps<'pull_request_page_opened'>, 'has_review' | 'provider'> {
  if (!worktreeId) {
    return { has_review: false, provider: 'none' }
  }
  const targetState =
    worktreeId === state.activeWorktreeId ? state : { ...state, activeWorktreeId: worktreeId }
  const tabState = getActivePullRequestTabState(targetState)
  if (tabState) {
    return {
      has_review: true,
      provider: toPullRequestOpenProvider(tabState.provider)
    }
  }
  const worktree = getIndexedWorktreeMap(selectWorktreesByRepo(state)).get(worktreeId) ?? null
  if (!worktree) {
    return { has_review: false, provider: 'none' }
  }
  if ((worktree.linkedGitLabMR ?? null) !== null) {
    return { has_review: true, provider: 'gitlab' }
  }
  if (worktree.linkedPR != null && !isGitHubPRSuppressed(worktree, worktree.linkedPR)) {
    return { has_review: true, provider: 'github' }
  }
  if (
    (worktree.linkedBitbucketPR ?? null) !== null ||
    (worktree.linkedAzureDevOpsPR ?? null) !== null ||
    (worktree.linkedGiteaPR ?? null) !== null
  ) {
    return { has_review: true, provider: 'other' }
  }
  return { has_review: false, provider: 'none' }
}

export function trackPullRequestPageOpened(props: EventProps<'pull_request_page_opened'>): void {
  track('pull_request_page_opened', props)
}

export function trackPullRequestPageOpenedFromStore(input: {
  surface: PullRequestPageSurface
  source: PullRequestPageOpenSource
  worktreeId?: string | null
}): void {
  const snapshot =
    input.surface === 'folder_sidebar'
      ? { has_review: false, provider: 'none' as const }
      : resolvePullRequestOpenSnapshot(useAppStore.getState(), input.worktreeId)
  trackPullRequestPageOpened({
    surface: input.surface,
    source: input.source,
    ...snapshot
  })
}

export function trackPullRequestShortcutOpened(): void {
  const store = useAppStore.getState()
  if (!store.rightSidebarOpen || store.rightSidebarEffectiveTab !== 'checks') {
    trackPullRequestPageOpenedFromStore({ surface: 'sidebar', source: 'shortcut' })
  }
}

export function usePullRequestActionTracker(provider: string | null | undefined) {
  const surface = usePullRequestSurface()
  return (
    action: PullRequestPageAction,
    placement?: PullRequestPageActionPlacement,
    detail?: PullRequestPageActionDetail
  ): void => trackPullRequestPageAction({ surface, provider, action, placement, detail })
}

export function trackOnOk<T extends { ok: boolean }>(
  promise: Promise<T>,
  onOk: () => void
): Promise<T> {
  return promise.then((res) => {
    if (res.ok) {
      onOk()
    }
    return res
  })
}

export function trackPullRequestPageAction(input: {
  surface: PullRequestPageSurface
  provider: string | null | undefined
  action: PullRequestPageAction
  placement?: PullRequestPageActionPlacement
  detail?: PullRequestPageActionDetail
}): void {
  const props: EventProps<'pull_request_page_action'> = {
    surface: input.surface,
    provider: toPullRequestTelemetryProvider(input.provider),
    action: input.action,
    ...(input.placement !== undefined ? { placement: input.placement } : {}),
    ...(input.detail !== undefined ? { detail: input.detail } : {})
  }
  track('pull_request_page_action', props)
}
