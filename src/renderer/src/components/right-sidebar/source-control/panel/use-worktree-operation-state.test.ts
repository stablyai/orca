// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { nativeChatComposerDraftWritesSettled } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { GitHistoryResult } from '../../../../../../shared/git/history/git-history-types'
import type {
  GitStatusEntry,
  GitStatusResult
} from '../../../../../../shared/git/status/git-status-types'
import { useSourceControlCommitAction } from '../commit/use-commit-action'
import { refreshGitStatusForWorktree } from '../sync/git-status-refresh'
import { recordFailedRemoteAction } from '../sync/settle-worktree-notices'
import { useSourceControlWorktreeOperationState } from './use-worktree-operation-state'
import { keepCreateReviewFields, readCreateReviewDraft } from './worktree-operation-store'

const STAGED: GitStatusEntry = {
  path: 'a.ts',
  status: 'modified',
  area: 'staged',
  indexOid: 'blob-new'
}
const UNSTAGED: GitStatusEntry = { ...STAGED, area: 'unstaged', indexOid: 'blob-old' }
const HISTORY: GitHistoryResult = {
  items: [
    { id: 'c3', parentIds: ['c2'], subject: 'Add a', message: 'Add a\n' },
    { id: 'c1', parentIds: [], subject: 'init', message: 'init' }
  ],
  hasIncomingChanges: false,
  hasOutgoingChanges: true,
  hasMore: false,
  limit: 50
}
const SERVER = 'ssh:server'
const LOCAL_TARGET = { kind: 'local' as const }

const gitStatus = vi.fn<() => Promise<GitStatusResult>>()

beforeEach(() => {
  vi.stubGlobal('api', {
    git: {
      commit: async () => ({ success: false, error: 'lint failed' }),
      history: async () => HISTORY,
      status: gitStatus
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function selectHost(worktreeId: string, hostId: ExecutionHostId): void {
  useAppStore.setState({ activeWorktreeId: worktreeId, activeWorkspaceExecutionHostId: hostId })
}

function mountPanel(worktreeId: string) {
  return renderHook(() => {
    const state = useSourceControlWorktreeOperationState({
      activeWorktreeId: worktreeId,
      activeWorktreeInstanceId: undefined,
      conflictOperation: 'unknown'
    })
    const commit = useSourceControlCommitAction({
      ...state,
      activeRepoTarget: LOCAL_TARGET,
      activeWorktree: null,
      activeWorktreeId: worktreeId,
      beginGitBranchCompareRequest: () => {},
      branchName: 'main',
      compareBaseRef: null,
      displayedUpstream: undefined,
      entries: [STAGED],
      head: null,
      refreshActiveGitStatusAfterMutation: async () => {},
      refreshBranchCompareRef: { current: async () => {} },
      refreshGitHistoryRef: { current: async () => {} },
      unresolvedConflictCount: 0,
      worktreePath: '/repo'
    })
    return { ...state, ...commit }
  })
}

type Panel = ReturnType<typeof mountPanel>['result']

async function landStatus(
  worktreeId: string,
  hostId: ExecutionHostId,
  head: string,
  entries: GitStatusEntry[],
  ahead: number,
  branch = 'main',
  whileReading?: () => Promise<void>
): Promise<void> {
  gitStatus.mockImplementationOnce(async () => {
    await whileReading?.()
    return {
      head,
      branch: `refs/heads/${branch}`,
      entries,
      conflictOperation: 'unknown',
      upstreamStatus: { hasUpstream: true, ahead, behind: 0 }
    }
  })
  await act(() =>
    refreshGitStatusForWorktree({
      target: LOCAL_TARGET,
      ownerHostId: hostId,
      worktreeId,
      worktreePath: '/repo',
      connectionId: hostId === SERVER ? 'server' : undefined,
      deps: useAppStore.getState()
    })
  )
}

async function failCommitAndPush(
  worktreeId: string,
  panel: Panel,
  message = 'Add a'
): Promise<void> {
  await act(async () => {
    panel.current.updateCommitDraft(message)
    expect(await panel.current.handleCommit()).toBe(false)
    recordFailedRemoteAction(panel.current.operationStore, worktreeId, {
      kind: 'push',
      message: 'Push failed',
      rawError: 'hook',
      branchName: 'main'
    })
  })
}

const notices = ({ current }: Panel) => [current.commitError, current.remoteActionError?.message]

it('keeps a failed commit or push notice while it is true and drops it once status shows it done', async () => {
  selectHost('wt', 'local')
  const { result } = mountPanel('wt')
  const land = (...status: [string, GitStatusEntry[], number, string?, (() => Promise<void>)?]) =>
    landStatus('wt', 'local', ...status)

  await land('c1', [STAGED], 0)
  await failCommitAndPush('wt', result)
  // The upstream counts here still predate the unpushed commit.
  expect(notices(result)).toEqual(['lint failed', 'Push failed'])

  // Someone else commits, then an autostash rebase leaves the file unstaged.
  await land('c2', [STAGED], 1)
  expect(notices(result)).toEqual(['lint failed', 'Push failed'])
  await land('c2', [UNSTAGED], 1)
  expect(notices(result)).toEqual(['lint failed', 'Push failed'])

  // The files are stashed and another branch is checked out.
  await land('c0', [], 0, 'other')
  expect(notices(result)).toEqual(['lint failed', 'Push failed'])

  // The commit lands with one file still being edited, then the push does.
  await land('c3', [{ ...STAGED, area: 'unstaged' }], 2)
  expect(notices(result)).toEqual([null, 'Push failed'])
  await waitFor(() => expect(result.current.operationStore.getState().draft).toBe(''))

  // A terminal checkout of a pushed branch and back.
  await land('c0', [], 0, 'other')
  expect(notices(result)).toEqual([null, 'Push failed'])
  await land('c3', [], 2)
  expect(notices(result)).toEqual([null, 'Push failed'])
  // The push happens while another branch is checked out.
  await land('c0', [], 0, 'other')
  await land('c3', [], 0)
  expect(notices(result)).toEqual([null, undefined])

  // A push that moved the branch before it failed did not finish.
  await land('c3', [], 1)
  await failCommitAndPush('wt', result)
  await land('c3', [], 0)
  expect(notices(result)).toEqual(['lint failed', 'Push failed'])
  // The same, with a poll that read the old counts landing after the failure.
  await land('c3', [], 1, 'main', () => failCommitAndPush('wt', result))
  await land('c3', [], 0)
  expect(notices(result)).toEqual(['lint failed', 'Push failed'])
})

it('keeps an unsent message that is only a part of the landed one', async () => {
  selectHost('part', 'local')
  const { result } = mountPanel('part')
  await landStatus('part', 'local', 'c1', [STAGED], 0)
  await failCommitAndPush('part', result, 'Add')

  await landStatus('part', 'local', 'c3', [], 1)
  expect(notices(result)).toEqual([null, 'Push failed'])
  expect(result.current.operationStore.getState().draft).toBe('Add')
})

it.each([
  { panel: 'kept mounted', remount: false },
  { panel: 'mounted again', remount: true }
])("ignores another host's status for the same worktree id, panel $panel", async ({ remount }) => {
  const worktreeId = `twin-${remount}`
  selectHost(worktreeId, 'local')
  let panel = mountPanel(worktreeId)
  await landStatus(worktreeId, 'local', 'c1', [STAGED], 2)
  await failCommitAndPush(worktreeId, panel.result)

  if (remount) {
    panel.unmount()
  }
  act(() => selectHost(worktreeId, SERVER))
  const server = remount ? mountPanel(worktreeId) : panel
  await landStatus(worktreeId, SERVER, 's9', [], 0)
  expect(notices(server.result)).toEqual([null, undefined])

  if (remount) {
    server.unmount()
  }
  act(() => selectHost(worktreeId, 'local'))
  panel = remount ? mountPanel(worktreeId) : panel
  expect(notices(panel.result)).toEqual(['lint failed', 'Push failed'])
  // The shared slots still hold the server's clean status, so a commit sent now must not record it.
  await failCommitAndPush(worktreeId, panel.result)
  await landStatus(worktreeId, 'local', 'c1', [UNSTAGED], 2)
  expect(notices(panel.result)).toEqual(['lint failed', 'Push failed'])

  await landStatus(worktreeId, 'local', 'c3', [], 0)
  expect(notices(panel.result)).toEqual([null, undefined])
})

it('brings typed commit and pull request texts back on the next run, also when they load late', async () => {
  const disk = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(disk)
  await hydrateNativeChatComposerDrafts()
  selectHost('restart', SERVER)
  const { result } = mountPanel('restart')
  act(() => result.current.updateCommitDraft('fix: half typed'))
  const { operationStore } = result.current
  act(() => keepCreateReviewFields(operationStore, 'add-vat', { body: 'half typed' }, { body: 1 }))
  window.dispatchEvent(new Event('beforeunload'))
  await nativeChatComposerDraftWritesSettled()

  // A new run starts with empty memory and the same disk.
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(disk)
  act(() => operationStore.setState({ draft: '', createReviewDraft: null }))
  await act(() => hydrateNativeChatComposerDrafts())
  expect(operationStore.getState().draft).toBe('fix: half typed')
  expect(readCreateReviewDraft(operationStore, 'add-vat')).toEqual({
    branch: 'add-vat',
    fields: { body: 'half typed' },
    revisions: { body: 1 }
  })
  expect(readCreateReviewDraft(operationStore, 'other')).toBeNull()
  clearNativeChatComposerDraftsForTests()
})

it('forgets the message on the next run once the commit it was sent with is made', async () => {
  const disk = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(disk)
  await hydrateNativeChatComposerDrafts()
  const history = vi.fn(async () => HISTORY).mockRejectedValueOnce(new Error('host is away'))
  vi.stubGlobal('api', {
    git: { commit: () => new Promise(() => {}), history, status: gitStatus }
  })
  selectHost('quit', SERVER)
  const before = mountPanel('quit')
  await landStatus('quit', SERVER, 'c1', [STAGED], 0)
  act(() => before.result.current.updateCommitDraft('Add a'))
  act(() => void before.result.current.handleCommit())
  before.unmount()
  window.dispatchEvent(new Event('beforeunload'))
  await nativeChatComposerDraftWritesSettled()

  // A new run starts with empty memory and the same disk.
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(disk)
  act(() =>
    before.result.current.operationStore.setState({
      draft: '',
      sentCommit: null,
      isCommitting: false
    })
  )
  await act(() => hydrateNativeChatComposerDrafts())
  const { result } = mountPanel('quit')
  await landStatus('quit', SERVER, 'c1', [STAGED], 0)
  expect(result.current.operationStore.getState().draft).toBe('Add a')

  await landStatus('quit', SERVER, 'c3', [], 1)
  expect(result.current.operationStore.getState().draft).toBe('Add a')
  await landStatus('quit', SERVER, 'c3', [], 1)
  await waitFor(() => expect(result.current.operationStore.getState().draft).toBe(''))
  await nativeChatComposerDraftWritesSettled()
  expect((await disk.loadAll()).size).toBe(0)
  clearNativeChatComposerDraftsForTests()
})

it('keeps a message typed again after another commit went out during the history read', async () => {
  let answer: (history: GitHistoryResult) => void = () => {}
  const commit = vi
    .fn(async () => ({ success: true, error: '' }))
    .mockResolvedValueOnce({ success: false, error: 'lint failed' })
  const history = () => new Promise<GitHistoryResult>((resolve) => (answer = resolve))
  vi.stubGlobal('api', { git: { commit, history, status: gitStatus } })
  selectHost('again', 'local')
  const { result } = mountPanel('again')
  await landStatus('again', 'local', 'c1', [STAGED], 0)
  await failCommitAndPush('again', result)
  await landStatus('again', 'local', 'c3', [], 1)

  act(() => result.current.updateCommitDraft('Add b'))
  await act(async () => expect(await result.current.handleCommit()).toBe(true))
  act(() => result.current.updateCommitDraft('Add a'))
  await act(async () => answer(HISTORY))
  expect(result.current.operationStore.getState().draft).toBe('Add a')
})
