import { beforeEach, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../../shared/bots/bot-group'
import { openBotGroupLink } from './bot-group-link-open'
import { setBotHostListing } from './bot-catalog-snapshot'
import { publishBotGroups } from './bot-group-catalog-snapshot'
import { refreshBotHostGroups } from './bot-group-list'
import { cancelPendingBotThreadOpen } from './agent-session/open/bot-thread-open-lifecycle'

const group: BotGroup = {
  id: 'group',
  name: 'Release crew',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: 'release-crew',
  folderWorkspaceId: 'workspace',
  replyMode: { kind: 'mentions' },
  members: [],
  threads: []
}

// The home's workspace list read, held open until the test lets it finish.
const workspaceRead = vi.hoisted(() => {
  let finish = (): void => {}
  const read = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      })
  )
  return { read, finish: () => finish() }
})
// The window's store: the test plays the user selecting a workspace through its one subscriber.
const store = vi.hoisted(() => {
  let listener: ((state: object, previous: object) => void) | undefined
  return {
    subscribe: (next: typeof listener) => {
      listener = next
      return () => {
        listener = undefined
      }
    },
    selectWorkspace: (worktreeId: string) =>
      listener?.({ activeWorktreeId: worktreeId }, { activeWorktreeId: 'before' })
  }
})
const groupList = vi.hoisted(() => ({ read: vi.fn() }))
const activate = vi.hoisted(() => vi.fn((): object => ({ refused: { failureNotified: true } })))
const layout = vi.hoisted(() => ({
  state: {
    unifiedTabsByWorktree: {},
    groupsByWorktree: { 'folder:workspace': [{ id: 'pane', tabOrder: [] }] },
    layoutByWorktree: {},
    activeGroupIdByWorktree: { 'folder:workspace': 'pane' },
    getTab: () => ({ groupId: 'pane' }),
    focusGroup: vi.fn(),
    activateTab: vi.fn(),
    setActiveTabType: vi.fn()
  },
  open: vi.fn()
}))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({ ...layout.state, fetchFolderWorkspaces: workspaceRead.read }),
    subscribe: store.subscribe
  }
}))
vi.mock('./workspace/activation/worktree-activation', () => ({
  activateAndRevealFolderWorkspaceWithOutcome: activate
}))
vi.mock('@/runtime/workspace-layout/intents/layout-owner-content-tab-open', () => ({
  openContentTabThroughLayoutOwner: layout.open
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: groupList.read }))
vi.mock('@/runtime/rpc/targets/runtime-client-target', () => ({
  runtimeTargetEnvironmentId: () => undefined
}))
vi.mock('@/runtime/hosts/display/execution-host-display-label', () => ({
  selectExecutionHostDisplayLabel: () => 'This computer'
}))
vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn() } }))

beforeEach(() => {
  activate.mockClear()
  workspaceRead.read.mockClear()
  groupList.read.mockReset().mockImplementation(async () => ({ groups: [group] }))
})

it('reveals nothing when a newer navigation supersedes the open during the workspace fetch', async () => {
  const opening = openBotGroupLink('group', undefined)
  await vi.waitFor(() => expect(workspaceRead.read).toHaveBeenCalled())
  cancelPendingBotThreadOpen()
  workspaceRead.finish()
  await opening
  expect(activate).not.toHaveBeenCalled()
})

it('reveals nothing when the user selects another workspace during the workspace fetch', async () => {
  const opening = openBotGroupLink('group', undefined)
  await vi.waitFor(() => expect(workspaceRead.read).toHaveBeenCalled())
  store.selectWorkspace('elsewhere')
  workspaceRead.finish()
  await opening
  expect(activate).not.toHaveBeenCalled()
})

it('activates the group home when nothing supersedes the open', async () => {
  const opening = openBotGroupLink('group', undefined)
  await vi.waitFor(() => expect(workspaceRead.read).toHaveBeenCalled())
  workspaceRead.finish()
  await opening
  expect(activate).toHaveBeenCalledWith('workspace', {
    executionHostId: 'local',
    revealInSidebar: false
  })
})

it("shows a room main draws after the link's own activation selected the group's home", async () => {
  activate.mockImplementationOnce(() => {
    store.selectWorkspace('folder:workspace')
    return {}
  })
  layout.open.mockReturnValueOnce(true)
  const opening = openBotGroupLink('group', undefined)
  await vi.waitFor(() => expect(workspaceRead.read).toHaveBeenCalled())
  workspaceRead.finish()
  await opening
  // Main's frame arrives later and reports the tab it drew.
  layout.open.mock.calls[0][1].shown('room-tab')
  expect(layout.state.activateTab).toHaveBeenCalledWith('room-tab', {
    worktreeId: 'folder:workspace'
  })
})

it('opens a group whose first listing was superseded by a newer read', async () => {
  const created: BotGroup = { ...group, id: 'created', folderWorkspaceId: 'created-workspace' }
  const reads = [0, 1].map(() => Promise.withResolvers<{ groups: BotGroup[] }>())
  groupList.read
    .mockImplementationOnce(() => reads[0].promise)
    .mockImplementationOnce(() => reads[1].promise)
  const opening = openBotGroupLink('created', undefined)
  await vi.waitFor(() => expect(groupList.read).toHaveBeenCalledTimes(1))
  // A bots-changed event re-reads the host; the link's own read then publishes nothing.
  void refreshBotHostGroups('local')
  await vi.waitFor(() => expect(groupList.read).toHaveBeenCalledTimes(2))
  reads[0].resolve({ groups: [group, created] })
  // Let the superseded read settle on its own before the newer one answers.
  await new Promise((resolve) => setTimeout(resolve))
  reads[1].resolve({ groups: [group, created] })
  await vi.waitFor(() => expect(workspaceRead.read).toHaveBeenCalled())
  workspaceRead.finish()
  await opening
  expect(activate).toHaveBeenCalledWith('created-workspace', {
    executionHostId: 'local',
    revealInSidebar: false
  })
})

it('opens a group last listed by a paired server that is now disconnected', async () => {
  setBotHostListing({
    hosts: [
      { hostId: 'local', state: 'live' },
      { hostId: 'runtime:server', state: 'offline' }
    ],
    updateNeeded: []
  })
  publishBotGroups(
    [{ ...group, id: 'away', folderWorkspaceId: 'away-workspace' }],
    'runtime:server'
  )
  const opening = openBotGroupLink('away', undefined)
  await vi.waitFor(() => expect(workspaceRead.read).toHaveBeenCalled())
  workspaceRead.finish()
  await opening
  expect(activate).toHaveBeenCalledWith('away-workspace', {
    executionHostId: 'runtime:server',
    revealInSidebar: false
  })
})
