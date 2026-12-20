// @vitest-environment happy-dom
// Opening the panel or its tab is no user act: neither read may start a stopped WSL distro (E9).
import { act, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChecksDetailPollingPolicy } from '../../../../../shared/github/checks/checks-detail-polling-policy'
import { useChecksDetailTimer } from './refresh/use-checks-detail-timer'
import type { ChecksPanelPollingInput } from './refresh/use-checks-panel-polling'
import { useChecksPanelEntryRefreshAndTitleActions } from './refresh/use-checks-panel-entry-refresh-and-title-actions'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

type EntryModel = Parameters<typeof useChecksPanelEntryRefreshAndTitleActions>[0]

function testDouble<T>(value: Partial<Record<keyof T, unknown>>): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each double supplies every field the hook under test reads on this path.
  return value as T
}

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  vi.useFakeTimers()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

const repo = { id: 'repo-1', path: '/fixture/repo', executionHostId: null, connectionId: null }

function TimerHost({ fetchChecks }: { fetchChecks: () => Promise<void> }): null {
  const model = testDouble<ChecksPanelPollingInput>({
    activeGitLabReview: null,
    pr: { number: 7, state: 'open', checksStatus: 'pending' },
    prNumber: 7,
    prCacheKey: 'cache',
    hostedReviewCacheKey: 'cache',
    repo,
    branch: 'feature',
    isPanelVisible: true,
    setChecks: () => {},
    setChecksLoading: () => {},
    setComments: () => {},
    setCommentsLoading: () => {},
    pollIntervalRef: { current: 60_000 },
    prevChecksRef: { current: '' }
  })
  const modelRef = useRef(model)
  useEffect(() => {
    modelRef.current = model
  })
  const policyRef = useRef(new ChecksDetailPollingPolicy())
  useChecksDetailTimer({
    model,
    modelRef,
    policyRef,
    requestIdentity: 'a',
    fetchChecks,
    fetchGitLabDetails: fetchChecks
  })
  return null
}

function EntryHost({ model }: { model: EntryModel }): null {
  useChecksPanelEntryRefreshAndTitleActions(model)
  return null
}

it('reads checks on open without waking a stopped WSL distro', async () => {
  const fetchChecks = vi.fn(async () => {})
  act(() => root.render(<TimerHost fetchChecks={fetchChecks} />))
  await act(async () => vi.advanceTimersByTimeAsync(0))

  expect(fetchChecks).toHaveBeenCalled()
  expect(fetchChecks.mock.calls.flat()).not.toContainEqual(
    expect.objectContaining({ wakeWslDistro: true })
  )
})

it('refreshes checks on tab entry without waking a stopped WSL distro', async () => {
  const fetchChecks = vi.fn(async () => {})
  const fetchComments = vi.fn(async () => {})
  const model = testDouble<EntryModel>({
    activeGitLabReview: null,
    isNonGitHubReviewContext: false,
    isFolder: false,
    isPanelVisible: true,
    repo,
    branch: 'feature',
    activeWorktreeId: 'wt-1',
    prCacheKey: 'cache',
    prNumber: 7,
    enqueueGitHubPRRefresh: () => {},
    fetchChecks,
    fetchComments,
    pollIntervalRef: { current: 60_000 },
    prevChecksRef: { current: '' },
    titleInputFocusTimerRef: { current: null },
    titleInputRef: { current: null },
    mountedRef: { current: true },
    panelContextKeyRef: { current: '' }
  })
  act(() => root.render(<EntryHost model={model} />))

  expect(fetchChecks).toHaveBeenCalled()
  expect(fetchChecks.mock.calls.flat()).not.toContainEqual(
    expect.objectContaining({ wakeWslDistro: true })
  )
})
