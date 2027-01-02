// @vitest-environment happy-dom
// Guards #103559: with a cloud VM for each workspace, one delete question once counted every row again for
// every sentence and every answer, 1,020,100 row visits for 100 workspaces.
import { createElement } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import DeleteWorktreeDialog from './DeleteWorktreeDialog'
import type * as DialogCopy from './delete-worktree-dialog-copy'
import { runWorktreeBatchDelete } from './delete-worktree-flow'
import { toWorktreeDeleteIdentities } from './worktree-delete-request'

const work = vi.hoisted(() => ({ rowVisits: 0, sentences: 0, requests: 0 }))
vi.mock('./delete-worktree-dialog-copy', async (original) => {
  const copy = await original<typeof DialogCopy>()
  return {
    ...copy,
    countFolderWorkspaceDeletes: (...args: Parameters<typeof copy.countFolderWorkspaceDeletes>) => {
      work.rowVisits += args[1].length
      return copy.countFolderWorkspaceDeletes(...args)
    },
    getDeleteWorktreeDialogCopy: (...args: Parameters<typeof copy.getDeleteWorktreeDialogCopy>) => {
      work.sentences += 1
      return copy.getDeleteWorktreeDialogCopy(...args)
    }
  }
})
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: async () => {
    work.requests += 1
    // One after the other, as machines do, so each answer could draw the question again.
    await new Promise((resolve) => setTimeout(resolve, work.requests * 2))
    return { worktrees: [] }
  }
}))
// Their rows redraw the dialog on their own; only the cloud VMs' share is counted.
vi.mock('./use-delete-worktree-status-hydration', () => {
  const none = new Map()
  return { useDeleteWorktreeStatusHydration: () => none }
})
vi.mock('./use-delete-worktree-at-risk-local-files', () => {
  const none = new Map()
  return { useDeleteWorktreeAtRiskLocalFiles: () => none }
})

afterEach(() => vi.unstubAllGlobals())

async function askAbout(count: number): Promise<typeof work> {
  const rows = Array.from({ length: count }, (_, index) =>
    makeWorktree({ id: `shop::/w/${index}`, repoId: 'shop', hostId: `runtime:vm-${index}` })
  )
  vi.stubGlobal('api', {})
  useAppStore.setState({
    activeModal: 'none',
    worktreesByRepo: { shop: rows },
    destroyableVms: rows.map(({ id }, index) => ({
      workspaceId: id,
      runtimeEnvironmentId: `vm-${index}`
    })),
    settings: getDefaultSettings('/home/me')
  })
  const { unmount } = render(createElement(DeleteWorktreeDialog))
  Object.assign(work, { rowVisits: 0, sentences: 0, requests: 0 })
  act(() => void runWorktreeBatchDelete(toWorktreeDeleteIdentities(rows)))
  await waitFor(() =>
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Delete' }).disabled).toBe(false)
  )
  const counted = { ...work }
  unmount()
  return counted
}

it('visits each row once and builds its sentences twice, however many cloud VMs answer', async () => {
  expect(await askAbout(10)).toEqual({ rowVisits: 10, sentences: 22, requests: 10 })
  expect(await askAbout(100)).toEqual({ rowVisits: 100, sentences: 202, requests: 100 })
})
