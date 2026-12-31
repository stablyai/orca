import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { executeWorktreeCreation } from './worktree-creation-flow-execute'
import { makeVisiblePendingWorktreeCreation } from './pending-worktree-creation.test-fixture'

const create = vi.fn()

beforeEach(() => {
  create.mockReset().mockRejectedValue(new Error('disk full'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('window', { api: { worktrees: { create } } })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it.each([
  { submitted: 'folder:submitted' as const, parent: 'folder:submitted' },
  { submitted: null, parent: undefined }
])('keeps the parent active at submit through Retry: $submitted', async ({ submitted, parent }) => {
  const entry = makeVisiblePendingWorktreeCreation('creation-1')
  useAppStore.setState({
    repos: [
      {
        id: 'repo',
        path: '/repo',
        displayName: 'repo',
        badgeColor: '',
        addedAt: 0,
        projectGroupId: 'group-1'
      }
    ],
    projectGroups: [
      {
        id: 'group-1',
        name: 'platform',
        parentPath: '/repo',
        parentGroupId: null,
        createdFrom: 'manual',
        tabOrder: 0,
        isCollapsed: false,
        color: null,
        createdAt: 0,
        updatedAt: 0,
        executionHostId: 'local'
      }
    ],
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'submitted' }),
      makeFolderWorkspace({ id: 'later' })
    ],
    activeWorkspaceKey: 'folder:later',
    activeWorkspaceExecutionHostId: 'local',
    pendingWorktreeCreations: {
      'creation-1': {
        ...entry,
        request: {
          ...entry.request,
          agent: null,
          executionHostId: 'local',
          submittedActiveWorkspace: {
            activeWorkspaceKey: submitted,
            activeWorkspaceExecutionHostId: submitted && 'local'
          }
        }
      }
    }
  })

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { request } = useAppStore.getState().pendingWorktreeCreations['creation-1']
    await executeWorktreeCreation('creation-1', request)
  }

  expect(create.mock.calls.map(([args]) => args.parentWorkspace)).toEqual([parent, parent])
})
