import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../../../shared/bots/bot.test-fixture'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { createWorkspaceTabCloseCommands } from './workspace-tab-close-commands'

// The Home lock is checked before the close is written; this reads the window store's write.
vi.mock('../../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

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

  beforeEach(() => {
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
  })

  afterEach(() => {
    setBotHostListing({ hosts: [], updateNeeded: [] })
    useAppStore.setState(initial, true)
  })

  it('keeps a Home that locked while its close was pending', () => {
    // Asked for while unlocked, as a pending admission or confirmation leaves it.
    const commands = createWorkspaceTabCloseCommands({ worktreeId: HOME, groupTabs: [home] })
    useAppStore.setState({ folderWorkspaces: [makeFolderWorkspace({ id: 'home' })] })
    commands.closeItem('home', { skipRunningProcessConfirm: true })
    expect(openTabIds()).toEqual(['home'])
  })

  it('closes it while nothing proves this app owns the workspace', () => {
    createWorkspaceTabCloseCommands({ worktreeId: HOME, groupTabs: [home] }).closeItem('home', {
      skipRunningProcessConfirm: true
    })
    expect(openTabIds()).toEqual([])
  })
})
