// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  GitStatusEntry,
  GitUpstreamStatus
} from '../../../../../../shared/git/status/git-status-types'
import type { GitPushTarget } from '../../../../../../shared/worktree/types'
import { useAppStore } from '@/store/index'
import type { ChecksPanelGitStatusSnapshot } from './checks-panel-git-status-snapshot'

const mocks = vi.hoisted(() => ({
  getRuntimeGitStatus: vi.fn(),
  getRuntimeGitUpstreamStatus: vi.fn()
}))

vi.mock('@/runtime/source-control/git/runtime-git-status-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRuntimeGitStatus: mocks.getRuntimeGitStatus
}))
vi.mock('@/runtime/source-control/git/runtime-git-sync-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRuntimeGitUpstreamStatus: mocks.getRuntimeGitUpstreamStatus
}))
vi.mock('@/lib/workspace/ownership/worktree-git-copy', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveWorktreeGitCopyNow: (worktreeId: string) => ({
    worktreeId,
    hostId: null,
    connectionId: undefined,
    transport: { kind: 'local' }
  })
}))

import { useChecksPanelGitStatusEffects } from './use-checks-panel-git-status-effects'

type EffectsInput = Parameters<typeof useChecksPanelGitStatusEffects>[0]
type FixtureFields<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends object
    ? { [Key in keyof T]?: FixtureFields<T[Key]> }
    : T

function panelModel(value: FixtureFields<EffectsInput>): EffectsInput {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies every field the git status effects read; the rest of the panel model is unused here.
  return value as EffectsInput
}

const WORKTREE_ID = 'wt-1'
const CONTEXT_KEY = 'context-1'
const REPO = { id: 'repo-1', path: '/fixture/repo', executionHostId: null, connectionId: null }
const OWNER_TARGET = { kind: 'local' } as const
const PUSH_TARGET: GitPushTarget = { remoteName: 'fork', branchName: 'feature' }
const UPSTREAM: GitUpstreamStatus = {
  hasUpstream: true,
  upstreamName: 'origin/feature',
  ahead: 1,
  behind: 0
}
const updateWorktreeGitIdentity = vi.fn()
const getHostedReviewCreationEligibility = vi.fn()
const setHostedReviewCreationSnapshot = vi.fn()

/** What the worktree holds on disk, which the panel's own owner-scoped read answers from. */
let worktree: { entries: GitStatusEntry[]; head: string }

function edited(path: string, added: number): GitStatusEntry {
  return { path, status: 'modified', area: 'unstaged', added, removed: 0 }
}

/** The global status poller observes the worktree and publishes it to the store. */
function globalPollSees(entries: GitStatusEntry[], head = worktree.head): void {
  worktree = { entries, head }
  useAppStore.getState().setGitStatus(WORKTREE_ID, { entries, conflictOperation: 'unknown', head })
}

function useChecksPanelGitStatusHost(pushTarget: GitPushTarget | null): () => void {
  const gitStatusInvalidation = useAppStore((s) => s.gitStatusByWorktree[WORKTREE_ID])
  const remoteStatusInvalidation = useAppStore((s) => s.remoteStatusesByWorktree[WORKTREE_ID])
  const [gitStatusSnapshot, setGitStatusSnapshot] = useState<ChecksPanelGitStatusSnapshot | null>(
    null
  )
  const [gitStatusRefreshNonce, setGitStatusRefreshNonce] = useState(0)
  const [, setGitStatusProbeErrorContextKey] = useState<string | null>(null)
  const panelContextKeyRef = useRef(CONTEXT_KEY)
  const gitStatusSnapshotRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const eligibilityHeadOidRef = useRef<string | null>(null)
  useChecksPanelGitStatusEffects(
    panelModel({
      activeConnectionId: null,
      activeWorktreeId: WORKTREE_ID,
      activeWorktreePath: '/fixture/repo',
      activeWorktreePushTarget: pushTarget,
      branch: 'feature',
      eligibilityHeadOidRef,
      eligibilityRefreshNonce: 0,
      getHostedReviewCreationEligibility,
      gitStatusInvalidation,
      gitStatusReadyForPanelContext: false,
      gitStatusRefreshNonce,
      gitStatusSnapshot,
      gitStatusSnapshotRetryTimerRef,
      isFolder: false,
      isPanelVisible: true,
      localExecutionScope: 'host',
      ownerTarget: OWNER_TARGET,
      panelContextKey: CONTEXT_KEY,
      panelContextKeyRef,
      remoteStatusInvalidation,
      repo: REPO,
      repoConnectionId: null,
      runtimeEnvironmentId: null,
      setGitStatusProbeErrorContextKey,
      setGitStatusRefreshNonce,
      setGitStatusSnapshot,
      setHostedReviewCreationSnapshot,
      updateWorktreeGitIdentity
    })
  )
  return () => setGitStatusRefreshNonce((value) => value + 1)
}

/** Long enough for a read to settle and for the panel's 3s refresh floor to pass. */
async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3_000)
  })
}

function reads(): { status: number; upstream: number } {
  return {
    status: mocks.getRuntimeGitStatus.mock.calls.length,
    upstream: mocks.getRuntimeGitUpstreamStatus.mock.calls.length
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  useAppStore.setState(useAppStore.getInitialState(), true)
  mocks.getRuntimeGitStatus.mockReset().mockImplementation(async () => ({
    entries: worktree.entries,
    conflictOperation: 'unknown',
    head: worktree.head,
    branch: 'refs/heads/feature',
    upstreamStatus: UPSTREAM
  }))
  mocks.getRuntimeGitUpstreamStatus.mockReset().mockImplementation(async () => UPSTREAM)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

// Perf contract (PR #56603): with Checks visible, every global status refresh that moved a line count re-ran
// the panel's own `git status` (with line stats) and its push-target upstream probe. The panel
// reads only dirty/head/upstream, so only those, or a refresh request, may start a read.
it('starts no git read while only line counts and paths change in the store', async () => {
  globalPollSees([edited('a.ts', 1)], 'aaa')
  useAppStore.getState().setUpstreamStatus(WORKTREE_ID, UPSTREAM)
  const { result } = renderHook(() => useChecksPanelGitStatusHost(PUSH_TARGET))
  await settle()
  expect(reads()).toEqual({ status: 1, upstream: 1 })

  // An agent keeps editing: the tree stays dirty on the same commit.
  for (const entries of [
    [edited('a.ts', 9)],
    [edited('a.ts', 9), edited('b.ts', 2)],
    [edited('b.ts', 4)]
  ]) {
    act(() => globalPollSees(entries))
    await settle()
  }
  expect(reads()).toEqual({ status: 1, upstream: 1 })

  // Each change the panel does consume costs exactly one read.
  act(() => globalPollSees([]))
  await settle()
  expect(reads()).toEqual({ status: 2, upstream: 2 })
  act(() => globalPollSees([], 'bbb'))
  await settle()
  expect(reads()).toEqual({ status: 3, upstream: 3 })
  act(() => useAppStore.getState().setUpstreamStatus(WORKTREE_ID, { ...UPSTREAM, ahead: 2 }))
  await settle()
  expect(reads()).toEqual({ status: 4, upstream: 4 })
  act(() => result.current())
  await settle()
  expect(reads()).toEqual({ status: 5, upstream: 5 })
})

it('reads status without line stats', async () => {
  globalPollSees([edited('a.ts', 1)], 'aaa')
  renderHook(() => useChecksPanelGitStatusHost(null))
  await settle()
  expect(mocks.getRuntimeGitStatus.mock.calls.map(([, options]) => options)).toEqual([
    { admissionTier: 'status', includeLineStats: false, origin: 'checks-panel' }
  ])
})

it('re-reads once on the next entries change when its snapshot missed what the store saw', async () => {
  globalPollSees([edited('a.ts', 1)], 'aaa')
  // Stashed between two global polls: the panel's read lands on a clean tree.
  worktree = { entries: [], head: 'aaa' }
  renderHook(() => useChecksPanelGitStatusHost(null))
  await settle()
  expect(reads()).toEqual({ status: 1, upstream: 0 })

  // Popped again: the store never saw the clean tree, so its dirty flag does not flip.
  act(() => globalPollSees([edited('a.ts', 3)]))
  await settle()
  expect(reads()).toEqual({ status: 2, upstream: 0 })

  act(() => globalPollSees([edited('a.ts', 7)]))
  await settle()
  expect(reads()).toEqual({ status: 2, upstream: 0 })
})

it('heals when a newer entries publication lands while an earlier clean read awaits upstream status', async () => {
  globalPollSees([edited('a.ts', 1)], 'aaa')
  worktree = { entries: [], head: 'aaa' }
  let releaseUpstream!: (status: GitUpstreamStatus) => void
  mocks.getRuntimeGitUpstreamStatus.mockImplementationOnce(
    () =>
      new Promise<GitUpstreamStatus>((resolve) => {
        releaseUpstream = resolve
      })
  )
  renderHook(() => useChecksPanelGitStatusHost(PUSH_TARGET))
  await act(async () => {
    await Promise.resolve()
  })
  expect(reads()).toEqual({ status: 1, upstream: 1 })

  // A new dirty entries array arrives while the first read's upstream probe is still in flight.
  act(() => globalPollSees([edited('a.ts', 2)]))
  // The earlier clean read commits now; it must schedule one healing re-read.
  await act(async () => {
    releaseUpstream(UPSTREAM)
    await Promise.resolve()
  })
  await settle()
  expect(reads()).toEqual({ status: 2, upstream: 2 })
})
