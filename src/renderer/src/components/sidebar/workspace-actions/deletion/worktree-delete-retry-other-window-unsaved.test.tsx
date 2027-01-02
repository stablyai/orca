// @vitest-environment happy-dom
import type React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Worktree } from '#shared/worktree/types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import type { OtherWindowTabOverview } from '#shared/window-ownership/window-ownership-contracts'
import { runWorktreeDeleteWithToast } from './run-worktree-delete-with-toast'

const sonner = vi.hoisted(() => {
  const shown: {
    id?: string
    title?: React.ReactNode
    description?: React.ReactNode
    duration?: number
  } = {}
  return {
    shown,
    dismiss: vi.fn(),
    show: (
      title: React.ReactNode,
      options?: { id?: string; description?: React.ReactNode; duration?: number }
    ) => {
      shown.id = options?.id
      shown.title = title
      shown.description = options?.description
      shown.duration = options?.duration
    }
  }
})
vi.mock('sonner', () => ({
  toast: { error: sonner.show, info: sonner.show, dismiss: sonner.dismiss }
}))

afterEach(() => {
  cleanup()
  sonner.dismiss.mockClear()
  sonner.shown.id = undefined
  sonner.shown.title = undefined
  sonner.shown.description = undefined
  sonner.shown.duration = undefined
  vi.unstubAllGlobals()
  useAppStore.setState({ worktreesByRepo: {}, deleteStateByWorktreeId: {} })
})

const ID = 'web::/work/web-feature'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the toast reads only the row's id and host.
const row = { id: ID, repoId: 'web', path: '/work/web-feature', hostId: 'local' } as Worktree
const TAB: OtherWindowTabOverview = {
  windowKey: 'win-2',
  hostId: 'local',
  workspaceKey: ID,
  tabId: 'tab-1',
  entityId: 'file-1',
  groupId: 'group-1',
  contentType: 'editor',
  title: 'notes.md',
  secondaryText: 'docs/notes.md',
  filePath: '/work/web-feature/docs/notes.md',
  isDirty: true,
  createdAt: 0
}

function prepare(tabs: OtherWindowTabOverview[] | Promise<OtherWindowTabOverview[]>) {
  vi.stubGlobal('api', { ownership: { listOtherWindowTabs: async () => tabs } })
  setWindowOwnershipSnapshot(
    {
      claims: [],
      ownerByWorkspace: {},
      splitByWorkspace: {
        [workspaceIdentityOf('local', ID)]: [{ windowKey: 'win-2', tabIds: ['tab-1'] }]
      }
    },
    { hydrated: true }
  )
  const removeWorktree = vi.fn(async () => ({ ok: false as const, error: 'dirty' }))
  useAppStore.setState({
    removeWorktree,
    worktreesByRepo: { web: [{ ...row, instanceId: 'refused' }] },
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
  return removeWorktree
}

it('refuses a toast Force Delete retry while another window holds unsaved text in the workspace', async () => {
  const removeWorktree = prepare([TAB])
  await runWorktreeDeleteWithToast(
    { id: ID, executionHostId: 'local', checkoutId: null },
    'web-feature'
  )
  render(<>{sonner.shown.description}</>)
  expect(removeWorktree).toHaveBeenCalledTimes(1)

  fireEvent.click(screen.getByRole('button', { name: 'Force Delete' }))
  await waitFor(() =>
    expect(sonner.shown.title).toBe('Save or close 1 unsaved file in web-feature first')
  )
  expect(removeWorktree).toHaveBeenCalledTimes(1)
})

it('still retries when the other window has no unsaved text in the workspace', async () => {
  const removeWorktree = prepare([{ ...TAB, isDirty: false }])
  await runWorktreeDeleteWithToast(
    { id: ID, executionHostId: 'local', checkoutId: null },
    'web-feature'
  )
  render(<>{sonner.shown.description}</>)

  act(() => fireEvent.click(screen.getByRole('button', { name: 'Force Delete' })))
  await waitFor(() => expect(removeWorktree).toHaveBeenCalledTimes(2))
})

it('never deletes a replacement that took the path while the other windows were asked', async () => {
  const lookup = Promise.withResolvers<OtherWindowTabOverview[]>()
  const removeWorktree = prepare(lookup.promise)
  await runWorktreeDeleteWithToast(
    { id: ID, executionHostId: 'local', checkoutId: null },
    'web-feature'
  )
  render(<>{sonner.shown.description}</>)

  fireEvent.click(screen.getByRole('button', { name: 'Force Delete' }))
  act(() =>
    useAppStore.setState({ worktreesByRepo: { web: [{ ...row, instanceId: 'replacement' }] } })
  )
  sonner.shown.title = undefined
  lookup.resolve([])
  await waitFor(() => expect(sonner.shown.title).toBe('Workspace list changed'))
  expect(removeWorktree).toHaveBeenCalledTimes(1)
})

it('names the workspace and stays open when Delete Anyway is refused without another choice', async () => {
  const removeWorktree = prepare([])
  const mark = (error: string, canWaiveArchiveHook: boolean) =>
    useAppStore.setState({
      deleteStateByWorktreeId: {
        [ID]: {
          isDeleting: false,
          error,
          canForceDelete: false,
          canWaiveArchiveHook,
          forceDeleteReason: null,
          executionHostId: 'local'
        }
      }
    })
  mark('script timed out', true)
  await runWorktreeDeleteWithToast(
    { id: ID, executionHostId: 'local', checkoutId: null },
    'web-feature'
  )
  const first = render(<>{sonner.shown.description}</>)
  const closingId = sonner.shown.id
  removeWorktree.mockImplementationOnce(async () => {
    mark('script may still run', false)
    return { ok: false as const, error: 'script may still run' }
  })
  sonner.shown.title = undefined
  fireEvent.click(screen.getByRole('button', { name: 'Delete Anyway' }))
  await waitFor(() => expect(sonner.shown.title).toBeDefined())
  first.unmount()
  // A notice that reuses the closing one's ID disappears with it.
  expect(sonner.dismiss).toHaveBeenCalledWith(closingId)
  expect(sonner.shown.id).not.toBe(closingId)

  const { container } = render(
    <TooltipProvider>
      {sonner.shown.title}
      {sonner.shown.description}
    </TooltipProvider>
  )
  expect(container.textContent).toContain('Failed to delete workspace web-feature')
  expect(container.textContent).toContain('script may still run')
  expect(screen.queryByRole('button', { name: 'Delete Anyway' })).toBeNull()
  expect(sonner.shown.duration).toBe(Infinity)
})
