// @vitest-environment happy-dom
import { createElement, type ReactNode } from 'react'
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useAppStore } from '@/store'
import { getWorktreeOperationStore } from '../panel/worktree-operation-store'
import { refreshSourceControlAfterRemoteAction } from './remote-refresh'
import { useSourceControlRemoteActionRunner } from './use-remote-action-runner'

const gitStatus = vi.hoisted(
  (): { branch?: string; head?: string; fail?: boolean; readError?: string } => ({
    branch: 'refs/heads/feature'
  })
)
vi.mock('@/runtime/source-control/git/runtime-git-status-client', () => ({
  getRuntimeGitStatus: vi.fn(async () => {
    if (gitStatus.fail) {
      throw new Error('git status timed out')
    }
    return {
      entries: [],
      branch: gitStatus.branch,
      head: gitStatus.head,
      readError: gitStatus.readError
    }
  })
}))
const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }))

vi.mock('./remote-refresh', () => ({
  refreshSourceControlAfterRemoteAction: vi.fn(),
  resolveRemoteActionError: () => 'Push failed'
}))

const MARKER = { branch: 'feature', upstreamOid: 'upstream-1', state: 'done' as const }

const initialSettings = useAppStore.getState().settings

afterEach(() => {
  cleanup()
  useAppStore.setState({ settings: initialSettings })
  gitStatus.branch = 'refs/heads/feature'
  gitStatus.fail = false
  gitStatus.readError = undefined
  gitStatus.head = undefined
  toastError.mockClear()
})

function renderRunner(
  worktreeId: string,
  actions: {
    pushBranch?: (...args: unknown[]) => Promise<void>
    rebaseFromBase?: () => Promise<unknown>
    handleCommit?: () => Promise<boolean>
    readStatus?: () => Promise<void>
    remoteStatus?: unknown
  },
  confirm: (options: unknown) => Promise<boolean> = vi.fn(async () => true)
) {
  const operationStore = getWorktreeOperationStore(worktreeId, 'local', 'instance-1')
  operationStore.setState({ orcaRebase: MARKER })
  const noop = vi.fn(async () => {})
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(ConfirmationDialogContext.Provider, { value: confirm }, children)
  const { result } = renderHook(
    () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; every field is stubbed, but vi.fn stubs are looser than the store action signatures.
      useSourceControlRemoteActionRunner({
        activeRepoTarget: { kind: 'local' },
        activeWorktree: null,
        activeWorktreeId: worktreeId,
        branchName: 'feature',
        effectiveBaseRef: 'origin/main',
        fastForwardBranch: noop,
        fetchBranch: noop,
        grouped: { staged: [], unstaged: [], untracked: [] },
        handleCommit: actions.handleCommit ?? vi.fn(async () => true),
        operationStore,
        pullBranch: noop,
        pushBranch: actions.pushBranch ?? noop,
        rebaseFromBase: actions.rebaseFromBase ?? noop,
        refreshActiveGitStatusAfterMutation: actions.readStatus ?? noop,
        refreshBranchCompareRef: { current: noop },
        refreshGitHistoryRef: { current: noop },
        remoteStatus: actions.remoteStatus,
        remoteStatusForActions: undefined,
        syncBranch: noop,
        worktreePath: `/repo/${worktreeId}`
      } as unknown as Parameters<typeof useSourceControlRemoteActionRunner>[0]),
    { wrapper }
  )
  return { operationStore, ...result.current }
}

it('keeps the post-rebase marker when the push is rejected, and retires it once one lands', async () => {
  const rejected = renderRunner('wt-push-rejected', {
    pushBranch: vi.fn(async () => {
      throw new Error('rejected')
    })
  })
  await expect(rejected.runRemoteAction('push')).resolves.toMatchObject({ status: 'failed' })
  expect(rejected.operationStore.getState().orcaRebase).toEqual(MARKER)

  const landed = renderRunner('wt-push-landed', {})
  await expect(landed.runRemoteAction('push')).resolves.toEqual({ status: 'ok' })
  expect(landed.operationStore.getState().orcaRebase).toBeNull()
})

it("leaves the active worktree's marker alone when the rebase targets another worktree", async () => {
  const { operationStore, runRemoteAction } = renderRunner('wt-active', {
    rebaseFromBase: vi.fn(async () => ({ integratedUpstreamOid: 'upstream-2' }))
  })
  await runRemoteAction('rebase', {
    target: { target: { kind: 'local' }, worktreeId: 'wt-other', worktreePath: '/repo/wt-other' }
  })
  expect(operationStore.getState().orcaRebase).toEqual(MARKER)
})

it("shows a rebase on its own host's copy until status is read after it, even when it fails", async () => {
  const twin = getWorktreeOperationStore('wt-rebase-run', 'runtime:other', 'instance-1')
  const git = Promise.withResolvers<unknown>()
  const status = Promise.withResolvers<void>()
  const { operationStore, runRemoteAction } = renderRunner('wt-rebase-run', {
    rebaseFromBase: () => git.promise,
    readStatus: () => status.promise
  })
  const action = runRemoteAction('rebase')
  expect(operationStore.getState().rebaseRun).toEqual({ branch: 'feature', running: true })

  git.reject(new Error('conflict'))
  await expect(action).resolves.toMatchObject({ status: 'failed' })
  const read = vi
    .mocked(refreshSourceControlAfterRemoteAction)
    .mock.lastCall?.[0].refreshGitStatus()
  expect(operationStore.getState().rebaseRun).toEqual({ branch: 'feature', running: true })

  status.resolve()
  await read
  expect(operationStore.getState().rebaseRun).toEqual({ branch: 'feature', running: false })
  expect(twin.getState().rebaseRun).toBeNull()
})

it('Force Push asks first; Cancel leaves the remote and panel alone and keeps the commit', async () => {
  const pushBranch = vi.fn(async (..._args: unknown[]) => {})
  const handleCommit = vi.fn(async () => true)
  const confirm = vi.fn(async (_options: unknown) => false)
  const { operationStore, runRemoteAction, runCompoundCommitAction } = renderRunner(
    'wt-force-cancel',
    {
      pushBranch,
      handleCommit,
      // Patch-equivalent divergence makes Commit & Push take the lease-force path.
      remoteStatus: {
        hasUpstream: true,
        upstreamName: 'origin/topic',
        ahead: 1,
        behind: 1,
        behindCommitsArePatchEquivalent: true
      }
    },
    confirm
  )
  const sequence = operationStore.getState().remoteActionSequence

  await expect(runRemoteAction('force_push')).resolves.toEqual({ status: 'cancelled' })
  await runCompoundCommitAction('push')

  expect(confirm).toHaveBeenCalledTimes(2)
  expect(confirm.mock.calls[0][0]).toMatchObject({
    title: 'Force Push',
    // The tracked upstream is not certainly the push destination (pushRemote), so no name.
    description: 'This can overwrite other people’s commits on the remote.',
    confirmVariant: 'destructive'
  })
  expect(confirm.mock.calls[0][0]).toHaveProperty('dontAskAgain.onConfirmed')
  expect(handleCommit).toHaveBeenCalledTimes(1)
  expect(pushBranch).not.toHaveBeenCalled()
  expect(operationStore.getState().remoteActionSequence).toBe(sequence)
  expect(operationStore.getState().orcaRebase).toEqual(MARKER)
})

it('Force Push runs with lease once confirmed, and skips the dialog after Don’t ask again', async () => {
  const pushBranch = vi.fn(async (..._args: unknown[]) => {})
  const confirm = vi.fn(async (_options: unknown) => true)
  const { runRemoteAction } = renderRunner('wt-force-confirm', { pushBranch }, confirm)

  await expect(runRemoteAction('force_push')).resolves.toEqual({ status: 'ok' })
  expect(pushBranch.mock.calls[0][5]).toMatchObject({ forceWithLease: true })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the read field matters here.
  useAppStore.setState({ settings: { skipForcePushConfirm: true } as never })
  await expect(runRemoteAction('force_push')).resolves.toEqual({ status: 'ok' })
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(pushBranch).toHaveBeenCalledTimes(2)
})

it('names an explicit push target, and stops quietly if the branch changed while asking', async () => {
  const pushBranch = vi.fn(async (..._args: unknown[]) => {})
  const confirm = vi.fn(async (_options: unknown) => {
    gitStatus.branch = 'refs/heads/other'
    return true
  })
  const { operationStore, runRemoteAction } = renderRunner(
    'wt-force-moved',
    { pushBranch },
    confirm
  )
  const sequence = operationStore.getState().remoteActionSequence
  const target = {
    target: { kind: 'local' as const },
    worktreeId: 'wt-force-moved',
    worktreePath: '/repo/wt-force-moved',
    pushTarget: { remoteName: 'fork', branchName: 'feature' }
  }

  await expect(runRemoteAction('force_push', { target })).resolves.toEqual({ status: 'cancelled' })
  expect(confirm.mock.calls[0][0]).toMatchObject({
    description: 'This can overwrite other people’s commits on fork/feature.'
  })
  expect(pushBranch).not.toHaveBeenCalled()
  expect(operationStore.getState().remoteActionSequence).toBe(sequence)
})

it('reports a failed branch re-read and still does not push', async () => {
  const pushBranch = vi.fn(async (..._args: unknown[]) => {})
  const confirm = vi.fn(async (_options: unknown) => {
    gitStatus.fail = true
    return true
  })
  const { runRemoteAction } = renderRunner('wt-force-read-fails', { pushBranch }, confirm)

  await expect(runRemoteAction('force_push')).resolves.toEqual({ status: 'cancelled' })
  expect(toastError).toHaveBeenCalledTimes(1)
  expect(pushBranch).not.toHaveBeenCalled()
})

it('reports a git status that resolved with readError and does not push', async () => {
  const pushBranch = vi.fn(async (..._args: unknown[]) => {})
  const confirm = vi.fn(async (_options: unknown) => {
    gitStatus.readError = 'fatal: index file corrupt'
    gitStatus.branch = undefined
    return true
  })
  const { runRemoteAction } = renderRunner('wt-force-read-error', { pushBranch }, confirm)

  await expect(runRemoteAction('force_push')).resolves.toEqual({ status: 'cancelled' })
  expect(toastError).toHaveBeenCalledTimes(1)
  expect(pushBranch).not.toHaveBeenCalled()
})

it('force pushes a detached HEAD with an explicit target once confirmed', async () => {
  gitStatus.branch = undefined
  gitStatus.head = 'abc123'
  const pushBranch = vi.fn(async (..._args: unknown[]) => {})
  const { runRemoteAction } = renderRunner('wt-detached-active', { pushBranch })
  const target = {
    target: { kind: 'local' as const },
    worktreeId: 'wt-detached',
    worktreePath: '/repo/wt-detached',
    pushTarget: { remoteName: 'origin', branchName: 'feature' }
  }

  await expect(runRemoteAction('force_push', { target })).resolves.toEqual({ status: 'ok' })
  expect(pushBranch).toHaveBeenCalledTimes(1)
})
