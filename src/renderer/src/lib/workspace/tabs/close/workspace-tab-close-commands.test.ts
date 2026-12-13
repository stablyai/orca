import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { makeTestBot } from '../../../../../../shared/bots/bot.test-fixture'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { createWorkspaceTabCloseCommands } from './workspace-tab-close-commands'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const HOME = 'folder:home'
const bot = makeTestBot({ id: 'home-bot', folderWorkspaceId: 'home', chatSessionId: 'home-chat' })
// Restored from a session saved before tabs carried a host.
const home: Tab = {
  id: 'home',
  entityId: 'home-chat',
  groupId: 'group',
  worktreeId: HOME,
  contentType: 'agent-session',
  label: 'Home',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
}

const openTabIds = (): string[] =>
  (useAppStore.getState().unifiedTabsByWorktree[HOME] ?? []).map((tab) => tab.id)

describe('closing a hostless Home', () => {
  const initial = useAppStore.getState()
  let main: TabsDrawnFromMain | undefined

  beforeEach(async () => {
    setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
    publishBots([bot], { threadReplies: false, webhooks: false }, 'local')
    useAppStore.setState({
      unifiedTabsByWorktree: { [HOME]: [home] },
      groupsByWorktree: {
        [HOME]: [{ id: 'group', worktreeId: HOME, activeTabId: 'home', tabOrder: ['home'] }]
      },
      // Not yet this app's: its records have not arrived.
      folderWorkspaces: []
    })
    main = await drawTabsFromMain(useAppStore)
    // Keep the tab hostless in the window store, as a save from before tabs carried a host restores it.
    useAppStore.setState({ unifiedTabsByWorktree: { [HOME]: [home] } })
  })

  afterEach(() => {
    main?.close()
    setBotHostListing({ hosts: [], updateNeeded: [] })
    useAppStore.setState(initial, true)
  })

  it('keeps a Home that locked while its close was pending', async () => {
    // Asked for while unlocked, as a pending admission or confirmation leaves it.
    const commands = createWorkspaceTabCloseCommands({ worktreeId: HOME, groupTabs: [home] })
    useAppStore.setState({ folderWorkspaces: [makeFolderWorkspace({ id: 'home' })] })
    commands.closeItem('home', { skipRunningProcessConfirm: true })
    await main!.settle()
    expect(openTabIds()).toEqual(['home'])
  })

  it('closes it while nothing proves this app owns the workspace', async () => {
    createWorkspaceTabCloseCommands({ worktreeId: HOME, groupTabs: [home] }).closeItem('home', {
      skipRunningProcessConfirm: true
    })
    await main!.settle()
    expect(openTabIds()).toEqual([])
  })
})
