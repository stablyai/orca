import { beforeEach, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../../shared/bots/bot-group'
import type { LayoutApplyHandlers } from '@/runtime/workspace-layout/commands/layout-apply-send'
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
const activate = vi.hoisted(() =>
  vi.fn<() => object>(() => ({ refused: { failureNotified: true } }))
)
const tabs = vi.hoisted(() => ({
  activateTab: vi.fn(),
  createUnifiedTab: vi.fn(() => ({ id: 'drawn-here' })),
  focusGroup: vi.fn(),
  setActiveTabType: vi.fn()
}))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      fetchFolderWorkspaces: workspaceRead.read,
      unifiedTabsByWorktree: {},
      activeGroupIdByWorktree: {},
      ensureWorktreeRootGroup: () => 'root-group',
      getTab: () => undefined,
      ...tabs
    })
  }
}))
// Main owns the layout: the room opens through main, whose reply the test delivers.
const main = vi.hoisted((): { reply: LayoutApplyHandlers | undefined } => ({ reply: undefined }))
vi.mock('../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))
vi.mock('@/runtime/workspace-layout/commands/layout-apply-send', () => ({
  sendLayoutApply: (
    _state: unknown,
    _worktreeId: string,
    _command: unknown,
    handlers: LayoutApplyHandlers
  ) => {
    main.reply = handlers
    return true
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
  vi.clearAllMocks()
  main.reply = undefined
})

/** Opens the link up to its send to main; main's reply is the test's to deliver. */
async function openUntilSentToMain(): Promise<{
  opening: Promise<void>
  reply: LayoutApplyHandlers
}> {
  activate.mockReturnValueOnce({})
  const opening = openBotGroupLink('group', undefined)
  await vi.waitFor(() => expect(workspaceRead.read).toHaveBeenCalled())
  workspaceRead.finish()
  await vi.waitFor(() => expect(main.reply).toBeDefined())
  return { opening, reply: main.reply! }
}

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

it("leaves the tab in front alone when the open is cancelled before main's reply", async () => {
  const drawn = await openUntilSentToMain()
  cancelPendingBotThreadOpen()
  drawn.reply.apply({ tabId: 'room-tab' }, { framesKey: 'local', routed: false })
  await drawn.opening

  const asToday = await openUntilSentToMain()
  cancelPendingBotThreadOpen()
  asToday.reply.asToday()
  await asToday.opening

  expect(tabs.activateTab).not.toHaveBeenCalled()
  expect(tabs.createUnifiedTab).not.toHaveBeenCalled()
})

it('shows the room main drew, and only then settles, when nothing cancels the open', async () => {
  const { opening, reply } = await openUntilSentToMain()
  let settled = false
  void opening.then(() => (settled = true))
  await Promise.resolve()
  expect(settled).toBe(false)
  reply.apply({ tabId: 'room-tab' }, { framesKey: 'local', routed: false })
  await opening
  expect(tabs.activateTab).toHaveBeenCalledWith('room-tab', { worktreeId: expect.any(String) })
})
