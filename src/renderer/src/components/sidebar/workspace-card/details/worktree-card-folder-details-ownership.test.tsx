// @vitest-environment happy-dom

import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type * as RuntimeRpcModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { GitStatusResult } from '../../../../../../shared/git/status/git-status-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  referenceRepo,
  referenceWorkspace
} from '../review/workspace-reference-fixtures.test-support'
import { HoverCardBody } from '../hover/HoverCardBody'
import { useWorktreeCardDetailsHoverControl } from './worktree-card-details-hover-state'
import { WorktreeCardFolderDetails } from './WorktreeCardFolderDetails'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpcModule>()),
  callRuntimeRpc: vi.fn()
}))

const statusWithPaths = (...paths: string[]): GitStatusResult => ({
  entries: paths.map((path) => ({ path, area: 'unstaged', status: 'modified' })),
  conflictOperation: 'unknown'
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  replaceRuntimeEnvironmentRevisions([])
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('does not read a local same-path Git twin for an SSH-owned folder hover', async () => {
  const status = vi.fn(async () => statusWithPaths('local.ts'))
  vi.stubGlobal('api', { git: { status, cancelStatus: vi.fn(async () => {}) } })
  const localRepo: Repo = { ...referenceRepo, executionHostId: 'local', connectionId: 'stale-ssh' }
  const sshRepo: Repo = { ...referenceRepo, executionHostId: 'ssh:fixture-box' }
  const local = { ...referenceWorkspace, hostId: 'local' as const }
  const ssh = { ...referenceWorkspace, hostId: 'ssh:fixture-box' as const }
  useAppStore.setState({
    repos: [localRepo, sshRepo],
    worktreesByRepo: { [local.repoId]: [local, ssh] }
  })

  const card = render(<WorktreeCardFolderDetails workspace={ssh} repo={sshRepo} open />)
  expect(status).not.toHaveBeenCalled()
  expect(card.queryByText('1 changed file')).toBeNull()

  card.rerender(<WorktreeCardFolderDetails workspace={local} repo={localRepo} open />)
  expect(await card.findByText('1 changed file')).toBeTruthy()
  expect(status).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      worktreePath: local.path,
      connectionId: undefined,
      includeLineStats: false,
      includeUpstreamStatus: false
    })
  )
})

it('withdraws an open hover count when the same pairing ID names a replacement machine', async () => {
  const id = 'fixture-paired'
  const environment = { id, createdAt: 1, pairingRevision: 5 }
  const target = { kind: 'environment', environmentId: id }
  const workspace = { ...referenceWorkspace, runtimeOwnerEnvironmentId: id }
  const request = vi.mocked(callRuntimeRpc)
  const pending = Promise.withResolvers<GitStatusResult>()
  const current = Promise.withResolvers<GitStatusResult>()
  request
    .mockResolvedValueOnce(statusWithPaths('previous.ts'))
    .mockReturnValueOnce(pending.promise)
    .mockReturnValueOnce(current.promise)
  replaceRuntimeEnvironmentRevisions([environment])
  const card = render(<WorktreeCardFolderDetails workspace={workspace} repo={referenceRepo} open />)
  expect(await card.findByText('1 changed file')).toBeTruthy()

  await act(() => {
    replaceRuntimeEnvironmentRevisions([{ ...environment, pairingRevision: 6 }], {
      retired: [],
      sameHost: [{ id, fromRevision: 5, toRevision: 6 }]
    })
  })
  expect(card.queryByText('1 changed file')).not.toBeNull()
  expect(request).toHaveBeenCalledTimes(1)

  const replacement = { ...environment, pairingRevision: 6 }
  await act(() => {
    replaceRuntimeEnvironmentRevisions([replacement], { retired: [id], sameHost: [] })
  })
  expect(card.queryByText('1 changed file')).toBeNull()
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2))
  const retiredSignal = request.mock.calls[1]?.[3]?.signal
  expect(retiredSignal?.aborted).toBe(false)

  await act(() => {
    replaceRuntimeEnvironmentRevisions([replacement], { retired: [id], sameHost: [] })
    pending.resolve(statusWithPaths('stale-a.ts', 'stale-b.ts', 'stale-c.ts'))
  })
  expect(retiredSignal?.aborted).toBe(true)
  expect(card.queryByText('3 changed files')).toBeNull()
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3))
  expect(request.mock.calls[2]?.slice(0, 2)).toEqual([target, 'git.status'])
  expect(request.mock.calls[2]?.[2]).toEqual(
    expect.objectContaining({ includeLineStats: false, includeUpstreamStatus: false })
  )

  await act(() => current.resolve(statusWithPaths('current-a.ts', 'current-b.ts')))
  expect(card.queryByText('2 changed files')).not.toBeNull()
})

it('never revives a previous count when the hover target becomes available again', async () => {
  const pending = Promise.withResolvers<GitStatusResult>()
  const status = vi
    .fn<() => Promise<GitStatusResult>>()
    .mockResolvedValueOnce(statusWithPaths('previous.ts'))
    .mockReturnValueOnce(pending.promise)
  vi.stubGlobal('api', { git: { status, cancelStatus: vi.fn(async () => {}) } })
  const repo: Repo = { ...referenceRepo, executionHostId: 'local' }
  const workspace = { ...referenceWorkspace, hostId: 'local' as const }
  const sshRepo: Repo = { ...referenceRepo, executionHostId: 'ssh:fixture-box' }
  const ssh = { ...workspace, hostId: 'ssh:fixture-box' as const }
  useAppStore.setState({
    repos: [repo, sshRepo],
    worktreesByRepo: { [workspace.repoId]: [workspace, ssh] }
  })
  const card = render(<WorktreeCardFolderDetails workspace={workspace} repo={repo} open />)
  expect(await card.findByText('1 changed file')).toBeTruthy()

  card.rerender(<WorktreeCardFolderDetails workspace={ssh} repo={sshRepo} open />)
  expect(card.queryByText('1 changed file')).toBeNull()
  expect(status).toHaveBeenCalledTimes(1)
  card.rerender(<WorktreeCardFolderDetails workspace={workspace} repo={repo} open />)
  await waitFor(() => expect(status).toHaveBeenCalledTimes(2))
  expect(card.queryByText('1 changed file')).toBeNull()

  await act(() => pending.resolve(statusWithPaths('current-a.ts', 'current-b.ts')))
  expect(card.queryByText('2 changed files')).not.toBeNull()
})

function MountedHover({ open }: { open: boolean }) {
  const detailsHoverControl = useWorktreeCardDetailsHoverControl()
  return (
    <HoverCardBody
      workspace={{ ...referenceWorkspace, linkedPR: null }}
      repo={{ ...referenceRepo, executionHostId: 'local' }}
      open={open}
      issue={null}
      linearIssue={null}
      review={null}
      comment={null}
      showAttachmentCollection={false}
      detailsHoverControl={detailsHoverControl}
      onOpenLink={() => {}}
    />
  )
}

it('aborts immediately when a retained hover body closes and ignores a late count', async () => {
  const pending = Promise.withResolvers<GitStatusResult>()
  const status = vi.fn<Window['api']['git']['status']>().mockReturnValue(pending.promise)
  const cancelStatus = vi.fn(async () => {})
  vi.stubGlobal('api', { git: { status, cancelStatus } })
  useAppStore.setState({
    repos: [referenceRepo],
    worktreesByRepo: { [referenceWorkspace.repoId]: [referenceWorkspace] }
  })
  const card = render(<MountedHover open />)
  await waitFor(() => expect(status).toHaveBeenCalledTimes(1))
  const requestToken = status.mock.calls[0]?.[0]?.requestToken
  expect(requestToken).toBeTruthy()
  card.rerender(<MountedHover open={false} />)
  expect(cancelStatus).toHaveBeenCalledWith({ requestToken })
  await act(() => pending.resolve(statusWithPaths('late.ts')))
  expect(card.queryByText('1 changed file')).toBeNull()
  expect(card.getByText(referenceWorkspace.path)).toBeTruthy()
})
