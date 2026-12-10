import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { applyBotUpdates, type BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { updateBot } from '../runtime/rpc/methods/bots-update'
import type { RpcContext } from '../runtime/rpc/core'
import { makeTestBot } from './bot.test-fixture'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

/** A Claude bot whose Home chat now runs `chatAgent` (another agent after an in-chat switch). */
async function claudeBotWithHome(chatAgent: 'claude' | 'codex') {
  let saved = makeTestBot({
    id: 'bot-1',
    agent: 'claude',
    folderWorkspaceId: 'home-bot-1',
    chatSessionId: 'home-chat'
  })
  const location = {
    ...HOST_TEST_LOCATION,
    workspaceId: folderWorkspaceKey(saved.folderWorkspaceId),
    workspaceKind: 'folder' as const
  }
  const cur = await createQueuedMessageTestRig({
    // The rig's chat is Codex unless it is asked for Claude.
    ...(chatAgent === 'claude' ? { agent: 'claude' as const } : {}),
    sessionId: 'home-chat',
    restartable: true,
    location,
    attach: { options: { permissionMode: 'ask' } }
  })
  // Bot writes mint operation ids from the wall clock, which in the app is the host's clock.
  vi.spyOn(Date, 'now').mockReturnValue(HOST_TEST_NOW)
  setStructuredAgentSessionHost(cur.host)
  const update = async (
    _id: string,
    edit: BotHostUpdates | ((c: Bot) => BotHostUpdates | null)
  ) => {
    const u = typeof edit === 'function' ? edit(saved) : edit
    saved = u ? { ...applyBotUpdates(saved, u), updatedAt: saved.updatedAt + 1 } : saved
    return saved
  }
  const runtime = {
    bots: { list: () => [saved], update },
    ensureStructuredAgentSessionHost: async () => undefined,
    requireStore: () => ({ getSettings: () => ({ agentPermissionDefault: 'auto' }) })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext subset exercised by updateBot.
  const owner = { runtime } as unknown as RpcContext
  return {
    owner,
    saved: () => saved,
    mode: () => cur.store.getRecord('home-chat')?.permissionMode,
    dispose: async () => {
      vi.restoreAllMocks()
      setStructuredAgentSessionHost(null)
      await cur.dispose()
    }
  }
}

describe("a bot's Permissions pick applies to its existing Home chat", () => {
  it('moves the Home chat to the pick, to the default on reset, and refuses a teammate', async () => {
    const home = await claudeBotWithHome('claude')
    try {
      const { owner, mode } = home
      expect(mode()).toBe('ask')

      await updateBot({ botId: 'bot-1', updates: { permissionMode: 'full-access' } }, owner)
      expect(mode()).toBe('full-access')

      // Reset to default: the Home chat takes the mode a new chat would get from Settings.
      await updateBot({ botId: 'bot-1', updates: { permissionMode: null } }, owner)
      expect(mode()).toBe('auto')

      const teammate: RpcContext = {
        ...owner,
        callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-2' }
      }
      await expect(
        updateBot({ botId: 'bot-1', updates: { permissionMode: 'full-access' } }, teammate)
      ).rejects.toThrow('Only your owner changes')
      expect(home.saved().permissionMode).toBeUndefined()
      expect(mode()).toBe('auto')
    } finally {
      await home.dispose()
    }
  })

  it('reaches a Home chat that switched to another agent in the chat', async () => {
    const home = await claudeBotWithHome('codex')
    try {
      expect(home.mode()).toBe('ask')
      await updateBot({ botId: 'bot-1', updates: { permissionMode: 'full-access' } }, home.owner)
      expect(home.mode()).toBe('full-access')
    } finally {
      await home.dispose()
    }
  })
})
