// @vitest-environment happy-dom
import type React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Worktree } from '#shared/worktree/types'
import { useAppStore } from '@/store'
import { runWorktreeDeletesInParallel } from './worktree-delete-execution'
import { runWorktreeDeleteWithToast } from './run-worktree-delete-with-toast'

const sonner = vi.hoisted(() => {
  const shown: { title?: React.ReactNode; description?: React.ReactNode } = {}
  const show = (title: React.ReactNode, options?: { description?: React.ReactNode }) => {
    shown.title = title
    shown.description = options?.description
  }
  return { shown, show }
})
vi.mock('sonner', () => ({
  toast: { error: sonner.show, info: sonner.show, dismiss: vi.fn() }
}))

const ID = 'web::/work/feature'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleting reads only these fields.
const row = {
  id: ID,
  repoId: 'web',
  path: '/work/feature',
  displayName: 'feature',
  hostId: 'local',
  instanceId: 'one',
  checkoutId: 'at-start'
} as Worktree
const target = { id: ID, executionHostId: 'local' as const, checkoutId: 'at-start' }
const list = (...rows: Worktree[]) =>
  useAppStore.setState({ worktreesByRepo: rows.length ? { web: rows } : {} })
const press = (name: string) => act(() => fireEvent.click(screen.getByRole('button', { name })))

const openModal = vi.fn()
const removeWorktree = vi.fn()
let whileScriptRuns: (() => void) | undefined

beforeEach(() => {
  vi.stubGlobal('api', {
    ownership: { listOtherWindowTabs: async () => [] },
    workspaceCleanup: {}
  })
  removeWorktree.mockImplementation(async (removed: { id: string }) => {
    whileScriptRuns?.()
    const { deleteStateByWorktreeId } = useAppStore.getState()
    const state = { isDeleting: false, error: 'script', executionHostId: 'local' as const }
    useAppStore.setState({
      deleteStateByWorktreeId: {
        ...deleteStateByWorktreeId,
        [removed.id]: {
          ...state,
          canForceDelete: false,
          forceDeleteReason: null,
          canWaiveArchiveHook: true
        }
      }
    })
    return { ok: false, error: 'script' }
  })
  useAppStore.setState({ removeWorktree, openModal })
  list(row)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  whileScriptRuns = undefined
  vi.unstubAllGlobals()
  useAppStore.setState({
    worktreesByRepo: {},
    deleteStateByWorktreeId: {},
    worktreeLineageById: {}
  })
})

async function failScript(whileRunning?: () => void, force = false): Promise<void> {
  whileScriptRuns = whileRunning
  await runWorktreeDeleteWithToast(target, 'feature', { force })
  await act(async () => {})
  render(<>{sonner.shown.description}</>)
}

it('asks about the checkout the failed script left behind', async () => {
  await failScript(() => list({ ...row, checkoutId: 'after-script' }))
  press('Delete Anyway')
  await waitFor(() => expect(openModal).toHaveBeenCalledTimes(1))
  expect(openModal.mock.calls[0]).toMatchObject([
    'delete-worktree',
    {
      skipArchive: true,
      forceOnConfirm: false,
      worktreeDeleteIdentities: [{ id: ID, checkoutId: 'after-script' }]
    }
  ])
  expect(removeWorktree).toHaveBeenCalledTimes(1)
})

it('never asks to delete when another checkout took the path with the message open', async () => {
  await failScript()
  act(() => list({ ...row, checkoutId: 'replacement' }))
  press('Delete Anyway')
  await waitFor(() => expect(sonner.shown.title).toBe('Workspace list changed'))
  expect(openModal).not.toHaveBeenCalled()
  expect(removeWorktree).toHaveBeenCalledTimes(1)
})

it('takes no child workspace along and forces nothing', async () => {
  const child = { ...row, id: 'web::/work/child', path: '/work/child', instanceId: 'child' }
  await failScript()
  act(() => {
    list(row, child)
    useAppStore.setState({
      worktreeLineageById: {
        [child.id]: {
          worktreeId: child.id,
          worktreeInstanceId: 'child',
          parentWorktreeId: ID,
          parentWorktreeInstanceId: 'one',
          origin: 'manual',
          capture: { source: 'manual-action', confidence: 'explicit' },
          createdAt: 1
        }
      }
    })
  })
  press('Delete Anyway')
  await waitFor(() => expect(openModal).toHaveBeenCalledTimes(1))
  expect(openModal.mock.calls[0][1]).not.toHaveProperty('lineageDeleteIdentities')
  expect(openModal.mock.calls[0][1]).toMatchObject({ skipArchive: true, forceOnConfirm: false })
})

it.each([
  ['the checkout id could not be read', { ...row, checkoutId: undefined }, row],
  ['the checkout id could not be read again', row, { ...row, checkoutId: undefined }],
  ['the row gained its instance id', { ...row, instanceId: undefined }, row]
])('still asks when, with the message open, %s', async (_name, before, after) => {
  list(before)
  await failScript()
  act(() => list(after))
  press('Delete Anyway')
  await waitFor(() => expect(openModal).toHaveBeenCalledTimes(1))
  expect(openModal.mock.calls[0][1]).toMatchObject({
    skipArchive: true,
    worktreeDeleteIdentities: [{ checkoutId: 'at-start' }]
  })
})

it('deletes without a dialog, and without the script, when the window lost the row', async () => {
  await failScript(undefined, true)
  act(() => list())
  sonner.shown.description = undefined
  removeWorktree.mockImplementation(async () => {
    const state = { isDeleting: false, error: 'dirty', forceDeleteReason: 'dirty' as const }
    useAppStore.setState({ deleteStateByWorktreeId: { [ID]: { ...state, canForceDelete: true } } })
    return { ok: false, error: 'dirty' }
  })
  press('Delete Anyway')
  await waitFor(() => expect(removeWorktree).toHaveBeenCalledTimes(2))
  expect(removeWorktree.mock.calls[1]).toMatchObject([target, false, { skipArchive: true }])
  await waitFor(() => expect(sonner.shown.description).toBeTruthy())
  cleanup()
  render(<>{sonner.shown.description}</>)
  press('Force Delete')
  await waitFor(() => expect(removeWorktree).toHaveBeenCalledTimes(3))
  expect(removeWorktree.mock.calls[2]).toMatchObject([target, true, { skipArchive: true }])
})

it('never deletes unseen from Run Script Again when the window lost the row', async () => {
  await failScript()
  act(() => list())
  press('Run Script Again')
  await waitFor(() => expect(sonner.shown.title).toBe('Workspace list changed'))
  expect(removeWorktree).toHaveBeenCalledTimes(1)
})

it('leaves an open dialog, and what is typed there, alone', async () => {
  await failScript()
  act(() => useAppStore.setState({ activeModal: 'new-workspace-composer' }))
  press('Delete Anyway')
  press('Run Script Again')
  expect(screen.getByRole('status').textContent).toBe('Close the open dialog first.')
  act(() => useAppStore.setState({ activeModal: 'none' }))
  expect(openModal).not.toHaveBeenCalled()
  press('Delete Anyway')
  await waitFor(() => expect(openModal).toHaveBeenCalledTimes(1))
})

it('opens the ordinary dialog, script included, from Run Script Again', async () => {
  await failScript()
  press('Run Script Again')
  await waitFor(() => expect(openModal).toHaveBeenCalledTimes(1))
  expect(openModal.mock.calls[0][1]).toMatchObject({ skipArchive: false })
  expect(openModal.mock.calls[0][1]).not.toHaveProperty('forceOnConfirm')
})

it('skips the script only for the workspace it failed in, and Force Delete keeps that', async () => {
  const other = { ...row, id: 'web::/work/other', path: '/work/other' }
  list(row, other)
  removeWorktree.mockImplementation(async (removed: { id: string }) => {
    if (removed.id !== ID) {
      return { ok: true }
    }
    useAppStore.setState({
      deleteStateByWorktreeId: {
        [ID]: {
          isDeleting: false,
          error: 'dirty',
          executionHostId: 'local',
          canForceDelete: true,
          forceDeleteReason: 'dirty'
        }
      }
    })
    return { ok: false, error: 'dirty' }
  })
  await runWorktreeDeletesInParallel([row, other], {
    skipArchiveFor: { ...row, checkoutId: 'at-start' }
  })
  render(<>{sonner.shown.description}</>)
  press('Force Delete')
  await waitFor(() => expect(removeWorktree).toHaveBeenCalledTimes(3))
  const skipped = removeWorktree.mock.calls.map(([removed, , options]) => [
    removed.id,
    options?.skipArchive ?? false
  ])
  expect(skipped).toEqual(
    expect.arrayContaining([
      [ID, true],
      [other.id, false]
    ])
  )
  expect(skipped.at(-1)).toEqual([ID, true])
})
