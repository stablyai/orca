import { beforeEach, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../../shared/bots/bot-group'
import { openBotGroupLink } from './bot-group-link-open'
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
const activate = vi.hoisted(() => vi.fn(() => ({ refused: { failureNotified: true } }) as const))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({ fetchFolderWorkspaces: workspaceRead.read })
  }
}))
vi.mock('./workspace/activation/worktree-activation', () => ({
  activateAndRevealFolderWorkspaceWithOutcome: activate
}))
vi.mock('./bot-hosts', () => ({ botTarget: () => ({}), callBotRpc: vi.fn() }))
vi.mock('@/runtime/rpc/targets/runtime-client-target', () => ({
  runtimeTargetEnvironmentId: () => undefined
}))
vi.mock('@/runtime/hosts/display/execution-host-display-label', () => ({
  selectExecutionHostDisplayLabel: () => 'This computer'
}))
vi.mock('./bot-group-list', () => ({ refreshBotGroups: async () => {} }))
vi.mock('./bot-group-catalog-snapshot', () => ({ readBotGroups: () => [group] }))
vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn() } }))

beforeEach(() => {
  activate.mockClear()
  workspaceRead.read.mockClear()
})

it('reveals nothing when a newer navigation supersedes the open during the workspace fetch', async () => {
  const opening = openBotGroupLink('group', undefined)
  await vi.waitFor(() => expect(workspaceRead.read).toHaveBeenCalled())
  cancelPendingBotThreadOpen()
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
