// @vitest-environment happy-dom
// A failure toast must not outlive its workspace: removed another way, its buttons act on nothing.
import type React from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { useAppStore } from '@/store'
import { showDeleteWorktreeFailureToast } from './delete-worktree-failure-toast'

const sonner = vi.hoisted(() => {
  const shown: { description?: React.ReactNode } = {}
  return {
    shown,
    dismiss: vi.fn(),
    show: (_title: string, options: { description?: React.ReactNode }) => {
      shown.description = options.description
    }
  }
})
vi.mock('sonner', () => ({
  toast: { error: sonner.show, info: sonner.show, dismiss: sonner.dismiss }
}))

afterEach(() => {
  cleanup()
  sonner.dismiss.mockClear()
})

const ID = 'repo-a::/src/repo-a/w3'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the toast reads only the row's id and host.
const row = { id: ID, repoId: 'repo-a', path: '/src/repo-a/w3', hostId: 'local' } as Worktree

const show = (worktreeId: string, dismissWhenRowRemoved?: boolean) =>
  showDeleteWorktreeFailureToast({
    error: "WSL_BRIDGE_OFFLINE 'Ubuntu': offline",
    canForceDelete: false,
    canWaiveArchiveHook: true,
    forceDeleteReason: null,
    onViewChanges: () => {},
    onForceDelete: () => {},
    onDeleteAnyway: () => {},
    onRemoveFromOrca: () => {},
    worktreeId,
    executionHostId: 'local',
    worktreeName: 'w3',
    ...(dismissWhenRowRemoved ? { dismissWhenRowRemoved } : {})
  })

it('dismisses a worktree row failure toast once its workspace leaves the store', () => {
  useAppStore.setState({ worktreesByRepo: { 'repo-a': [row] } })
  show(ID, true)
  render(<>{sonner.shown.description}</>)
  expect(sonner.dismiss).not.toHaveBeenCalled()

  act(() => useAppStore.setState({ worktreesByRepo: { 'repo-a': [] } }))
  expect(sonner.dismiss).toHaveBeenCalledWith(`delete-worktree-failure:local|${ID}`)
})

it('keeps a folder workspace failure toast, whose workspace is never a worktree row', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the toast never reads folder records.
  useAppStore.setState({ worktreesByRepo: {}, folderWorkspaces: [{ id: 'fw1' }] as never })
  show('folder:fw1')
  render(<>{sonner.shown.description}</>)
  expect(sonner.dismiss).not.toHaveBeenCalled()
})
