// @vitest-environment happy-dom
// A failure toast must not outlive its workspace: removed another way, its buttons act on nothing.
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ARCHIVE_HOOK_UNCONFIRMED_STOP_ERROR } from '#shared/worktree/removal/archive-hook-removal-gate'
import { NESTED_WORKTREE_REMOVAL_PREFIX } from '#shared/worktree/removal/nested-removal'
import type { Worktree } from '#shared/worktree/types'
import { useAppStore } from '@/store'
import {
  makeFolderWorkspace,
  makeProjectGroup
} from '../../workspace-creation/folder/folder-workspace-composer-submit-fixtures'
import { runWorktreeDeleteWithToast } from './run-worktree-delete-with-toast'

const sonner = vi.hoisted(() => {
  const shown: { id?: string; description?: React.ReactNode } = {}
  return {
    shown,
    dismiss: vi.fn(),
    show: (_title: string, options: { id?: string; description?: React.ReactNode }) => {
      shown.id = options.id
      shown.description = options.description
    }
  }
})
vi.mock('sonner', () => ({
  toast: { error: sonner.show, info: sonner.show, dismiss: sonner.dismiss }
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  sonner.dismiss.mockClear()
})

const ID = 'repo-a::/src/repo-a/w3'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the toast reads only the row's id and host.
const row = { id: ID, repoId: 'repo-a', path: '/src/repo-a/w3', hostId: 'local' } as Worktree

it('never force deletes a replacement that took the refused workspace path', async () => {
  const removeWorktree = vi.fn(async () => ({ ok: false as const, error: 'dirty' }))
  useAppStore.setState({
    removeWorktree,
    worktreesByRepo: { 'repo-a': [{ ...row, instanceId: 'refused' }] },
    deleteStateByWorktreeId: {
      [ID]: {
        isDeleting: false,
        error: 'dirty',
        canForceDelete: true,
        forceDeleteReason: 'dirty',
        executionHostId: 'local'
      }
    }
  })
  await runWorktreeDeleteWithToast({ id: ID, executionHostId: 'local' }, 'w3')
  render(<>{sonner.shown.description}</>)
  expect(sonner.dismiss).not.toHaveBeenCalled()

  act(() =>
    useAppStore.setState({ worktreesByRepo: { 'repo-a': [{ ...row, instanceId: 'replacement' }] } })
  )
  expect(sonner.dismiss).toHaveBeenCalledWith(sonner.shown.id)
  fireEvent.click(screen.getByRole('button', { name: 'Force Delete' }))
  expect(removeWorktree).toHaveBeenCalledTimes(1)
})

it('closes a folder refusal when another window, the phone or the CLI removes the folder', async () => {
  const refusal = new Error(ARCHIVE_HOOK_UNCONFIRMED_STOP_ERROR)
  vi.stubGlobal('api', { folderWorkspaces: { delete: vi.fn().mockRejectedValue(refusal) } })
  const folder = makeFolderWorkspace({ id: 'folder' })
  const other = makeFolderWorkspace({ id: 'other' })
  useAppStore.setState({ projectGroups: [makeProjectGroup()], folderWorkspaces: [folder, other] })
  expect(
    await useAppStore
      .getState()
      .deleteFolderWorkspace('folder', { executionHostId: 'local', allowFailedArchiveHook: true })
  ).toBe(false)
  render(<>{sonner.shown.description}</>)
  expect(sonner.dismiss).not.toHaveBeenCalled()

  act(() => useAppStore.setState({ folderWorkspaces: [other] }))
  expect(sonner.dismiss).toHaveBeenCalledWith(sonner.shown.id)
})

// A second Delete all during the first one's refresh would lose its rows' deleting marks.
it('keeps Delete all busy until the list has refreshed after it stops partway', async () => {
  const nested = { path: `${row.path}/nested`, head: 'a', branch: 'refs/heads/nested' }
  const parent = { path: row.path, head: 'b', branch: 'refs/heads/w3' }
  const refreshed = Promise.withResolvers<[]>()
  vi.stubGlobal('api', { worktrees: { previewNestedRemoval: async () => [nested, parent] } })
  useAppStore.setState({
    removeWorktree: async (_target, _force, options) => ({
      ok: false,
      error: options?.approvedNestedWorktrees
        ? 'It is busy. Already deleted: nested.'
        : `${NESTED_WORKTREE_REMOVAL_PREFIX} ${nested.path}`
    }),
    fetchAllWorktrees: () => refreshed.promise,
    worktreesByRepo: { 'repo-a': [row] },
    deleteStateByWorktreeId: {}
  })
  await runWorktreeDeleteWithToast({ id: ID, executionHostId: 'local' }, 'w3')
  // Like the toaster, a new ID is a new notice.
  const notice = (): React.JSX.Element => (
    <React.Fragment key={sonner.shown.id}>{sonner.shown.description}</React.Fragment>
  )
  const view = render(notice())
  fireEvent.click(await screen.findByRole('button', { name: 'Delete all' }))
  await screen.findByText(nested.path)
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Delete' })))
  view.rerender(notice())

  await screen.findByText('It is busy. Already deleted: nested.')
  expect(screen.getByRole('button', { name: 'Deleting…' }).hasAttribute('disabled')).toBe(true)
  await act(async () => refreshed.resolve([]))
  expect(screen.getByRole('button', { name: 'Delete all' }).hasAttribute('disabled')).toBe(false)
})
