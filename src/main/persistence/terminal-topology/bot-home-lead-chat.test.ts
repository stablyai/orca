// A windowless host's Store keeps a bot's Home first on its page when a client pins or unpins a side chat.
import { describe, expect, it } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { LayoutCommand } from '../../../shared/workspace-layout/workspace-layout-command-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  createAdversarialHarness,
  LOCAL_HOST
} from '../loading-store/profile-writing/durable-mutation-group-commit-adversarial.test-fixture'

const PAGE = folderWorkspaceKey('bot-ws')

const BOT: Bot = {
  id: 'bot',
  name: 'Atlas',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: 'atlas',
  folderWorkspaceId: 'bot-ws',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'home-session',
  createdAt: 1,
  updatedAt: 1
}

const chat = (tabId: string, sessionId: string): LayoutCommand => ({
  type: 'openAgentSessionTab',
  workspace: PAGE,
  tabId,
  sessionId,
  agent: 'claude'
})

describe('bot Home lead on a windowless host', () => {
  it('keeps Home first when a side chat is pinned and unpinned through layout.apply', async () => {
    const { store } = await createAdversarialHarness()
    store.saveBot(BOT)
    for (const command of [
      chat('home', 'home-session'),
      chat('a', 'a-session'),
      chat('b', 'b-session')
    ]) {
      await store.applyLayoutCommand(command, [LOCAL_HOST])
    }
    const groupOrder = () => store.getWorkspaceSession().tabGroups?.[PAGE]?.[0]?.tabOrder

    const pinned = await store.applyLayoutCommand(
      { type: 'setTabProps', workspace: PAGE, tabId: 'b', isPinned: true },
      [LOCAL_HOST]
    )
    expect(pinned.ok).toBe(true)
    expect(groupOrder()).toEqual(['home', 'b', 'a'])

    await store.applyLayoutCommand(
      { type: 'setTabProps', workspace: PAGE, tabId: 'b', isPinned: false },
      [LOCAL_HOST]
    )
    expect(groupOrder()?.[0]).toBe('home')
  })
})
