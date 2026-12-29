// @vitest-environment happy-dom
import { renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { workspaceIdentityOf } from '../../../../../../shared/window-ownership/window-claims'
import type { OtherWindowTabOverview } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import { runWorktreeDelete } from './delete-worktree-flow'
import { deleteFolderWorkspaceUnlessUnsaved } from './folder-workspace-delete'
import { deleteThreadWorkspaces, threadDeleteTargets } from './thread-workspace-delete'
import { useRemovalUnsavedFiles } from './use-removal-unsaved-files'

const ID = 'web::/work/web-feature'
const TARGETS = [{ id: ID }]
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

it("lists a file unsaved in another window and asks about it despite Don't ask again", async () => {
  let tabs = [TAB, { ...TAB, tabId: 'tab-2', filePath: '/work/saved.md', isDirty: false }]
  vi.stubGlobal('api', { ownership: { listOtherWindowTabs: async () => tabs } })
  setWindowOwnershipSnapshot(
    {
      claims: [],
      ownerByWorkspace: {},
      splitByWorkspace: {
        [workspaceIdentityOf('local', ID)]: [{ windowKey: 'win-2', tabIds: ['tab-1', 'tab-2'] }]
      }
    },
    { hydrated: true }
  )
  const removed: string[] = []
  useAppStore.setState({
    worktreesByRepo: { web: [makeWorktree({ id: ID, repoId: 'web', path: '/work/web-feature' })] },
    settings: { ...getDefaultSettings('/home/me'), skipDeleteWorktreeConfirm: true },
    removeWorktree: async ({ id }) => {
      removed.push(id)
      return { ok: true }
    }
  })
  const { result } = renderHook(() => useRemovalUnsavedFiles(TARGETS, true))
  await waitFor(() =>
    expect(result.current.map((file) => file.relativePath)).toEqual(['docs/notes.md'])
  )
  runWorktreeDelete(ID)
  await waitFor(() => expect(useAppStore.getState().activeModal).toBe('delete-worktree'))
  expect(removed).toEqual([])

  // Saved over there, then back in this window: nothing is listed and the setting holds again.
  tabs = [{ ...TAB, isDirty: false }]
  useAppStore.setState({ activeModal: 'none' })
  window.dispatchEvent(new Event('focus'))
  await waitFor(() => expect(result.current).toEqual([]))
  runWorktreeDelete(ID)
  await waitFor(() => expect(removed).toEqual([ID]))
  expect(useAppStore.getState().activeModal).toBe('none')
})

it('keeps a folder workspace whose text is unsaved, or cannot be checked, in another window', async () => {
  const workspaceKey = 'folder:notes'
  const identity = workspaceIdentityOf('local', workspaceKey)
  let listTabs = async (): Promise<OtherWindowTabOverview[]> => [{ ...TAB, workspaceKey }]
  vi.stubGlobal('api', { ownership: { listOtherWindowTabs: () => listTabs() } })
  const removed: string[] = []
  useAppStore.setState({
    deleteFolderWorkspace: async (id) => {
      removed.push(id)
      return true
    }
  })
  const deleteNotes = (): Promise<boolean | null> =>
    deleteFolderWorkspaceUnlessUnsaved(useAppStore.getState, 'notes', 'local')

  const oneTabElsewhere = {
    claims: [],
    ownerByWorkspace: {},
    splitByWorkspace: { [identity]: [{ windowKey: 'win-2', tabIds: ['tab-1'] }] }
  }
  // A bot's window holds its whole home workspace.
  const allElsewhere = { claims: [], ownerByWorkspace: { [identity]: 'win-2' } }
  for (const snapshot of [oneTabElsewhere, allElsewhere]) {
    setWindowOwnershipSnapshot(snapshot, { hydrated: true })
    expect(await deleteNotes()).toBeNull()
  }
  listTabs = async () => {
    throw new Error('main is gone')
  }
  expect(await deleteNotes()).toBeNull()
  expect(removed).toEqual([])

  listTabs = async () => [{ ...TAB, workspaceKey, isDirty: false }]
  expect(await deleteNotes()).toBe(true)
  expect(removed).toEqual(['notes'])
})

it('refuses a thread moved to another window after the delete dialog opened', async () => {
  const id = '12345678-1234-4123-8123-123456789abc'
  const workspaceKey = `folder:${id}`
  const hostId = 'ssh:dev'
  const folder = makeFolderWorkspace({
    id,
    projectGroupId: 'thread-home-dev',
    folderPath: `/work/threads/${id}`,
    executionHostId: hostId,
    connectionId: 'dev'
  })
  vi.stubGlobal('api', { ownership: { listOtherWindowTabs: async () => [] } })
  const valid: boolean[] = []
  useAppStore.setState({
    folderWorkspaces: [folder],
    deleteFolderWorkspace: async (_, options) => {
      const allowed = options?.threadDelete?.stillValid()
      if (allowed === undefined) {
        throw new Error('Missing thread delete guard')
      }
      valid.push(allowed)
      return allowed
    }
  })
  const localTwin = { [workspaceIdentityOf('local', workspaceKey)]: 'win-2' }
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: localTwin }, { hydrated: true })
  const targets = threadDeleteTargets([{ id: workspaceKey, hostId, path: folder.folderPath }])
  await deleteThreadWorkspaces(targets)
  expect(valid).toEqual([true])

  setWindowOwnershipSnapshot(
    {
      claims: [],
      ownerByWorkspace: { ...localTwin, [workspaceIdentityOf(hostId, workspaceKey)]: 'win-2' }
    },
    { hydrated: true }
  )
  await deleteThreadWorkspaces(targets)
  expect(valid).toEqual([true, false])
})
