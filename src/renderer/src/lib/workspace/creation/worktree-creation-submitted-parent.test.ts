import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { executeWorktreeCreation } from './worktree-creation-flow-execute'
import { makeVisiblePendingWorktreeCreation } from './pending-worktree-creation.test-fixture'
import type { CreateWorktreeCall } from '@/store/slices/worktrees/create/worktree-create-payload'
import { buildLocalWorktreeCreateArgs } from '@/store/slices/worktrees/create/worktree-create-payload'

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

async function createOptionsForRoute(
  agentLaunchRoute: 'structured-native-chat' | 'terminal-tui'
): Promise<NonNullable<CreateWorktreeCall['options']>> {
  const createWorktree = vi.fn(async (_call: CreateWorktreeCall): Promise<never> => {
    throw new Error('stop after capturing create options')
  })
  const entry = makeVisiblePendingWorktreeCreation('creation-1')
  useAppStore.setState({
    createWorktree,
    pendingWorktreeCreations: {
      'creation-1': {
        ...entry,
        request: {
          ...entry.request,
          agent: 'codex',
          agentLaunchRoute,
          canSwitchToChat: true,
          executionHostId: 'local'
        }
      }
    }
  })

  await executeWorktreeCreation(
    'creation-1',
    useAppStore.getState().pendingWorktreeCreations['creation-1'].request
  )
  expect(createWorktree).toHaveBeenCalledTimes(1)
  const call = createWorktree.mock.calls[0]?.[0]
  expect(call?.options).toBeDefined()
  if (!call?.options) {
    throw new Error('create options were not captured')
  }
  return call.options
}

it('marks an explicit structured chat as the agent started after worktree creation', async () => {
  const options = await createOptionsForRoute('structured-native-chat')

  expect(options.agentStartedLater).toBe('codex')
})

it('does not mark a terminal TUI agent as started after worktree creation', async () => {
  const options = await createOptionsForRoute('terminal-tui')

  expect(options.agentStartedLater).toBeUndefined()
})

it('forwards a later-started agent through the local worktree create payload', () => {
  const args = buildLocalWorktreeCreateArgs(
    { repoId: 'repo', name: 'New', options: { agentStartedLater: 'codex' } },
    { name: 'New' }
  )

  expect(args.agentStartedLater).toBe('codex')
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
