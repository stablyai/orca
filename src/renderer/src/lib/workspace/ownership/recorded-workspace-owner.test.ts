import { describe, expect, it } from 'vitest'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { isHostedBotChatTab } from '../../../../../shared/bots/bot-home-tab'
import { hostlessChatsAreLocal } from './recorded-workspace-owner'

const HOME = 'folder:home'
const restoredHome = { contentType: 'agent-session', entityId: 'home', worktreeId: HOME } as const
const localBot = { hostId: 'local', folderWorkspaceId: 'home', chatSessionId: 'home' } as const

// A Home restored without a host is claimed only when this app's records own its workspace.
describe('claiming a Home restored without a host', () => {
  it("is the local bot's when this app owns the workspace", () => {
    const own = hostlessChatsAreLocal(
      { folderWorkspaces: [makeFolderWorkspace({ id: 'home' })] },
      HOME
    )
    expect(isHostedBotChatTab(restoredHome, localBot, own)).toBe(true)
  })

  it("is nobody's when the records cannot name this app the owner", () => {
    const unknown = hostlessChatsAreLocal({ folderWorkspaces: [] }, HOME)
    const twins = hostlessChatsAreLocal(
      {
        folderWorkspaces: [
          makeFolderWorkspace({ id: 'home', executionHostId: 'local' }),
          makeFolderWorkspace({ id: 'home', executionHostId: 'runtime:env-1' })
        ],
        activeWorktreeId: HOME,
        activeWorkspaceExecutionHostId: 'local'
      },
      HOME
    )
    expect(isHostedBotChatTab(restoredHome, localBot, unknown)).toBe(false)
    expect(isHostedBotChatTab(restoredHome, localBot, twins)).toBe(false)
  })

  it("is never a paired or SSH bot's, even in a workspace this app owns", () => {
    const own = hostlessChatsAreLocal(
      { folderWorkspaces: [makeFolderWorkspace({ id: 'home' })] },
      HOME
    )
    for (const hostId of ['runtime:env-1', 'ssh:box'] as const) {
      expect(isHostedBotChatTab(restoredHome, { ...localBot, hostId }, own)).toBe(false)
    }
  })
})
