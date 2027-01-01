import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { setAgentFullAccessPolicy } from '#shared/agent-launch/permissions/agent-full-access-policy'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { applyBotUpdates, type BotHostUpdates } from '#shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { updateBot } from '../../runtime/rpc/methods/bots-update'
import { syncBotHomePermission, syncDefaultBotHomePermissions } from './bot-home-permission-sync'
import { homesFollowed, type BotHomeFollowChanges } from '../core/bot-controller-store'
import type { RpcContext } from '../../runtime/rpc/core'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { makeTestBot } from '../core/bot.test-fixture'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

/** Home chats by session; moving `home-b` waits for `releaseB`. */
function heldHomeHost(modes: Record<string, string>, agentCopy?: string) {
  const records = new Map(
    Object.entries(modes).map(([id, permissionMode]) => [
      id,
      { provider: 'claude', agentCopy, permissionMode, lease: { runtimeFence: null } }
    ])
  )
  let releaseB = (): void => {}
  const bHeld = new Promise<void>((resolve) => {
    releaseB = resolve
  })
  const host = {
    deps: {
      store: {
        readOnly: false,
        deletedChats: { hasSession: () => false },
        isSessionUnreadable: () => false,
        getRecord: (id: string) => records.get(id)
      }
    },
    mutations: {
      setOption: async (
        _caller: unknown,
        params: { envelope: { sessionId: string }; value: string }
      ) => {
        if (params.envelope.sessionId === 'home-b') {
          await bHeld
        }
        records.get(params.envelope.sessionId)!.permissionMode = params.value
        return { ok: true }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host subset the sync reads.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
  return { records, releaseB: () => releaseB() }
}

describe("a bot's Permissions pick applies to its existing Home chat", () => {
  it('moves the Home chat to the pick, to the default on reset, and refuses a teammate', async () => {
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
      agent: 'claude',
      sessionId: 'home-chat',
      restartable: true,
      location,
      attach: { options: { permissionMode: 'ask' } }
    })
    try {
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
        parts: {
          bots: {
            records: {
              list: () => [saved],
              workChoices: () => BOT_WORK_CHOICE_DEFAULTS,
              update,
              setHomePermissionFollowed: async (
                byBot: ReadonlyMap<string, BotHomeFollowChanges>
              ) => {
                const changes = byBot.get(saved.id)
                saved = changes
                  ? { ...saved, homePermissionFollowed: homesFollowed(saved, changes) }
                  : saved
              }
            }
          },
          host: {
            requireStore: () => ({ getSettings: () => ({ agentPermissionDefault: 'auto' }) })
          },
          chatHost: { ensureStructuredAgentSessionHost: async () => undefined }
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext subset exercised by updateBot.
      const owner = { runtime } as unknown as RpcContext
      const mode = () => cur.store.getRecord('home-chat')?.permissionMode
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
      expect(saved.permissionMode).toBeUndefined()
      expect(mode()).toBe('auto')
    } finally {
      vi.restoreAllMocks()
      setStructuredAgentSessionHost(null)
      await cur.dispose()
    }
  })

  it('follows the Home copy permission even when the default grants full access', async () => {
    const { records } = heldHomeHost({ home: 'ask' }, 'claude.work')
    const { permissionMode: _pin, ...bot } = makeTestBot({
      agent: 'claude',
      agentCopy: 'claude.work',
      chatSessionId: 'home'
    })
    const copy = { id: 'claude.work', agent: 'claude', name: 'Work', permission: 'ask' }
    const settings = { agentPermissionDefault: 'full-access', agentCopies: [copy] }
    const runtime = {
      parts: {
        bots: { records: { list: () => [bot], setHomePermissionFollowed: async () => {} } },
        orchestration: { getExistingOrchestrationDbForReceipts: () => null },
        host: { requireStore: () => ({ getSettings: () => settings }) }
      }
    }
    const pass = (copiesOnly = false) =>
      syncDefaultBotHomePermissions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0],
        copiesOnly
      )
    try {
      await pass()
      expect(records.get('home')?.permissionMode).toBe('ask')
      settings.agentCopies = []
      await pass(true)
      expect(records.get('home')?.permissionMode).toBe('ask')
      settings.agentCopies = [{ ...copy, id: 'claude.renamed' }]
      await pass()
      expect(records.get('home')?.permissionMode).toBe('ask')
      settings.agentCopies = [copy]
      copy.permission = 'own'
      await pass(true)
      expect(records.get('home')?.permissionMode).toBe('own')
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  it('revokes full access after copy deletion only on an explicit reset to Default', async () => {
    const { records } = heldHomeHost({ home: 'full-access' }, 'claude.work')
    const { permissionMode: _pin, ...bot } = makeTestBot({
      agent: 'claude',
      agentCopy: 'claude.work',
      chatSessionId: 'home'
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
    const runtime = {
      parts: {
        bots: { records: { list: () => [bot], setHomePermissionFollowed: async () => {} } },
        orchestration: { getExistingOrchestrationDbForReceipts: () => null },
        host: {
          requireStore: () => ({
            getSettings: () => ({ agentPermissionDefault: 'ask', agentCopies: [] })
          })
        },
        chatHost: { ensureStructuredAgentSessionHost: async () => undefined }
      }
    } as unknown as Parameters<typeof syncBotHomePermission>[0]
    try {
      await syncDefaultBotHomePermissions(runtime, true)
      expect(records.get('home')?.permissionMode).toBe('full-access')
      await syncDefaultBotHomePermissions(runtime)
      expect(records.get('home')?.permissionMode).toBe('full-access')
      await syncBotHomePermission(runtime, bot.id)
      expect(records.get('home')?.permissionMode).toBe('ask')
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  it('leaves followed chats as they were while a team blocks full access, and moves them after', async () => {
    const { records } = heldHomeHost({ 'home-full': 'full-access', 'home-ask': 'ask' })
    const homeBot = (id: string, chatSessionId: string, followed: 'full-access' | 'ask'): Bot => {
      const { permissionMode: _pinned, ...bot } = makeTestBot({
        id,
        agent: 'claude',
        chatSessionId
      })
      return { ...bot, homePermissionFollowed: { [chatSessionId]: followed } }
    }
    let bots = [
      homeBot('bot-full', 'home-full', 'full-access'),
      homeBot('bot-ask', 'home-ask', 'ask')
    ]
    const runtime = {
      parts: {
        bots: {
          records: {
            list: () => bots,
            setHomePermissionFollowed: async (byBot: ReadonlyMap<string, BotHomeFollowChanges>) => {
              bots = bots.map((bot) => {
                const changes = byBot.get(bot.id)
                return changes
                  ? { ...bot, homePermissionFollowed: homesFollowed(bot, changes) }
                  : bot
              })
            }
          }
        },
        host: {
          requireStore: () => ({ getSettings: () => ({ agentPermissionDefault: 'full-access' }) })
        },
        chatHost: { ensureStructuredAgentSessionHost: async () => undefined }
      }
    }
    const pass = () =>
      syncDefaultBotHomePermissions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
      )
    setAgentFullAccessPolicy(() => true)
    try {
      await pass()
      expect(records.get('home-full')?.permissionMode).toBe('full-access')
      expect(records.get('home-ask')?.permissionMode).toBe('ask')
      expect(bots.map((bot) => bot.homePermissionFollowed)).toEqual([
        { 'home-full': 'full-access' },
        { 'home-ask': 'ask' }
      ])
      setAgentFullAccessPolicy(() => false)
      await pass()
      expect(records.get('home-ask')?.permissionMode).toBe('full-access')
      expect(bots[1]?.homePermissionFollowed).toEqual({ 'home-ask': 'full-access' })
    } finally {
      setAgentFullAccessPolicy(() => false)
      setStructuredAgentSessionHost(null)
    }
  })

  it("moves a Default bot's recorded group seats with the default and the owner's pick, never widening an unrecorded one", async () => {
    const follow = 'bot-group-member-follow'
    const missingCopy = 'bot-group-member-deleted-copy'
    const unseenTight = 'bot-group-member-unseen-tight'
    const unseenDefault = 'bot-group-member-unseen-default'
    const seat = (permissionMode: string, agentCopy?: string) => ({
      provider: 'claude',
      agentCopy,
      permissionMode,
      lease: { runtimeFence: null }
    })
    const records = new Map([
      [follow, seat('ask')],
      [missingCopy, seat('ask', 'claude.gone')],
      [unseenTight, seat('ask')],
      [unseenDefault, seat('auto')]
    ])
    const host = {
      deps: {
        store: {
          readOnly: false,
          deletedChats: { hasSession: () => false },
          isSessionUnreadable: () => false,
          getRecord: (id: string) => records.get(id)
        }
      },
      mutations: {
        setOption: async (
          _caller: unknown,
          params: { envelope: { sessionId: string }; value: string }
        ) => {
          records.get(params.envelope.sessionId)!.permissionMode = params.value
          return { ok: true }
        }
      }
    }
    const { permissionMode: _pinned, ...baseBot } = makeTestBot({
      id: 'bot-g',
      agent: 'claude',
      chatSessionId: null
    })
    let saved: Bot = {
      ...baseBot,
      homePermissionFollowed: { [follow]: 'ask', [missingCopy]: 'ask' }
    }
    const member = (sessionId: string) => ({ botId: saved.id, sessionId })
    const db = new OrchestrationDb(':memory:')
    db.botGroups.ensureBotGroupTables()
    db.botGroups.records.putBotGroup({
      id: 'room',
      name: 'Room',
      hostId: 'local',
      folder: 'room',
      folderWorkspaceId: 'folder',
      revision: 1,
      createdAt: 1,
      replyMode: { kind: 'bot', botId: saved.id },
      members: [member(follow), member(unseenTight), member(missingCopy)],
      threads: [{ id: 'thread', createdAt: 1, members: [member(unseenDefault)] }]
    })
    const runtime = {
      parts: {
        bots: {
          records: {
            list: () => [saved],
            workChoices: () => BOT_WORK_CHOICE_DEFAULTS,
            update: async (
              _id: string,
              edit: BotHostUpdates | ((c: Bot) => BotHostUpdates | null)
            ) => {
              const u = typeof edit === 'function' ? edit(saved) : edit
              saved = u ? { ...applyBotUpdates(saved, u), updatedAt: saved.updatedAt + 1 } : saved
              return saved
            },
            setHomePermissionFollowed: async (byBot: ReadonlyMap<string, BotHomeFollowChanges>) => {
              const changes = byBot.get(saved.id)
              saved = changes
                ? { ...saved, homePermissionFollowed: homesFollowed(saved, changes) }
                : saved
            }
          }
        },
        host: {
          requireStore: () => ({ getSettings: () => ({ agentPermissionDefault: 'auto' }) })
        },
        orchestration: { getExistingOrchestrationDbForReceipts: () => db },
        chatHost: { ensureStructuredAgentSessionHost: async () => undefined }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host subset the sync reads.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    const sync = () =>
      syncDefaultBotHomePermissions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
      )
    try {
      await sync()
      expect(records.get(follow)?.permissionMode).toBe('auto')
      expect(records.get(missingCopy)?.permissionMode).toBe('ask')
      // A seat from before seats were followed may hold an unrecorded pick: it is kept, never widened.
      expect(records.get(unseenTight)?.permissionMode).toBe('ask')
      expect(saved.homePermissionFollowed).toEqual({
        [follow]: 'auto',
        [missingCopy]: 'ask',
        [unseenTight]: 'picked',
        [unseenDefault]: 'auto'
      })
      await sync()
      expect(records.get(unseenTight)?.permissionMode).toBe('ask')

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext subset exercised by updateBot.
      const owner = { runtime } as unknown as RpcContext
      await updateBot({ botId: saved.id, updates: { permissionMode: 'full-access' } }, owner)
      expect([...records.values()].map((record) => record.permissionMode)).toEqual([
        'full-access',
        'full-access',
        'full-access',
        'full-access'
      ])
    } finally {
      db.close()
      setStructuredAgentSessionHost(null)
    }
  })
})
