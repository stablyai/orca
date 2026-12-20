import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { applyBotUpdates, type BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { updateBot } from '../runtime/rpc/methods/bots-update'
import {
  noteBotHomePermissionPicked,
  syncBotHomePermission,
  syncDefaultBotHomePermissions
} from './bot-home-permission-sync'
import { homesFollowed, type BotHomeFollowChanges } from './bot-controller-store'
import { readBotGroupPermissionSessions } from './bot-group-permission-sessions'
import { botGroupRuntimes } from './bot-group-runtime-registry'
import type { BotGroupRuntime } from './bot-group-runtime'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type { RpcContext } from '../runtime/rpc/core'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { makeTestBot } from './bot.test-fixture'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

/** Home chats by session; moving `home-b` waits for `releaseB`. */
function heldHomeHost(modes: Record<string, string>) {
  const records = new Map(
    Object.entries(modes).map(([id, permissionMode]) => [
      id,
      { provider: 'claude', permissionMode, lease: { runtimeFence: null } }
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
        bots: {
          list: () => [saved],
          update,
          setHomePermissionFollowed: async (byBot: ReadonlyMap<string, BotHomeFollowChanges>) => {
            const changes = byBot.get(saved.id)
            saved = changes
              ? { ...saved, homePermissionFollowed: homesFollowed(saved, changes) }
              : saved
          }
        },
        ensureStructuredAgentSessionHost: async () => undefined,
        requireStore: () => ({ getSettings: () => ({ agentPermissionDefault: 'auto' }) })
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

  it('applies permissions using record.provider even when a Home runs a different agent than bot.agent', async () => {
    let saved = makeTestBot({
      id: 'bot-1',
      agent: 'codex',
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
        bots: { list: () => [saved], update, setHomePermissionFollowed: async () => {} },
        ensureStructuredAgentSessionHost: async () => undefined,
        requireStore: () => ({ getSettings: () => ({ agentPermissionDefault: 'auto' }) })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext subset exercised by updateBot.
      const owner = { runtime } as unknown as RpcContext

      await updateBot({ botId: 'bot-1', updates: { permissionMode: 'full-access' } }, owner)
      expect(cur.store.getRecord('home-chat')?.permissionMode).toBe('full-access')
    } finally {
      vi.restoreAllMocks()
      setStructuredAgentSessionHost(null)
      await cur.dispose()
    }
  })

  it("moves a Default bot's Home chat with the Settings default, but not a mode picked in it", async () => {
    const { permissionMode: _pinned, ...bot } = makeTestBot({
      id: 'bot-1',
      agent: 'claude',
      folderWorkspaceId: 'home-bot-1',
      chatSessionId: 'home-chat'
    })
    const cur = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'home-chat',
      restartable: true,
      location: {
        ...HOST_TEST_LOCATION,
        workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
        workspaceKind: 'folder' as const
      },
      attach: { options: { permissionMode: 'ask' } }
    })
    try {
      vi.spyOn(Date, 'now').mockReturnValue(HOST_TEST_NOW)
      setStructuredAgentSessionHost(cur.host)
      let settings = { agentPermissionDefault: 'full-access' }
      let saved: Bot = bot
      const runtime = {
        bots: {
          list: () => [saved],
          setHomePermissionFollowed: async (byBot: ReadonlyMap<string, BotHomeFollowChanges>) => {
            const changes = byBot.get(saved.id)
            saved = changes
              ? { ...saved, homePermissionFollowed: homesFollowed(saved, changes) }
              : saved
          }
        },
        ensureStructuredAgentSessionHost: async () => undefined,
        requireStore: () => ({ getSettings: () => settings })
      }
      const sync = () =>
        syncDefaultBotHomePermissions(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
          runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
        )
      const mode = () => cur.store.getRecord('home-chat')?.permissionMode
      const pick = async (value: string, nth: number) => {
        const fields = { key: 'permissionMode', value }
        await cur.host.mutations.setOption(
          { callerKey: 'test' },
          {
            envelope: {
              sessionId: 'home-chat',
              clientOperationId: mintAgentSessionOperationId(HOST_TEST_NOW + nth),
              expectedRuntimeFence: cur.store.getRecord('home-chat')?.lease.runtimeFence ?? null,
              payloadFingerprint: computeAgentSessionPayloadFingerprint({
                method: 'agentSession.setOption',
                sessionId: 'home-chat',
                fields
              })
            },
            ...fields
          }
        )
      }

      // A Home made under an older default takes the current one.
      await sync()
      expect(mode()).toBe('full-access')

      settings = { agentPermissionDefault: 'ask' }
      await sync()
      expect(mode()).toBe('ask')

      // Picked in the chat: a later default leaves it alone.
      await pick('auto', 1)
      expect(mode()).toBe('auto')
      settings = { agentPermissionDefault: 'full-access' }
      await sync()
      expect(mode()).toBe('auto')

      // A default that passes through the picked mode does not make it a follower.
      settings = { agentPermissionDefault: 'auto' }
      await sync()
      settings = { agentPermissionDefault: 'ask' }
      await sync()
      expect(mode()).toBe('auto')

      // Picking back the mode Orca last gave it still leaves it the person's.
      await pick('ask', 2)
      settings = { agentPermissionDefault: 'full-access' }
      await sync()
      expect(mode()).toBe('ask')
    } finally {
      vi.restoreAllMocks()
      setStructuredAgentSessionHost(null)
      await cur.dispose()
    }
  })

  it("resets a bot to Default without waiting on another bot's Home still being moved", async () => {
    const { records, releaseB } = heldHomeHost({ 'home-a': 'ask', 'home-b': 'ask' })
    const pinned = makeTestBot({ id: 'bot-a', agent: 'claude', chatSessionId: 'home-a' })
    const { permissionMode: _pinned, ...onDefault } = makeTestBot({
      id: 'bot-b',
      agent: 'claude',
      chatSessionId: 'home-b'
    })
    let bots: Bot[] = [{ ...pinned, permissionMode: 'ask' }, onDefault]
    const runtime = {
      bots: { list: () => bots, setHomePermissionFollowed: async () => {} },
      ensureStructuredAgentSessionHost: async () => undefined,
      requireStore: () => ({ getSettings: () => ({ agentPermissionDefault: 'full-access' }) })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
    const syncRuntime = runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
    try {
      const pass = syncDefaultBotHomePermissions(syncRuntime)

      const { permissionMode: _reset, ...reset } = bots[0]!
      bots = [reset, onDefault]
      await syncBotHomePermission(syncRuntime, 'bot-a')
      expect(records.get('home-a')?.permissionMode).toBe('full-access')
      expect(records.get('home-b')?.permissionMode).toBe('ask')

      releaseB()
      await pass
      expect(records.get('home-b')?.permissionMode).toBe('full-access')
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  it('lets a pass read the entries the pass before it saves', async () => {
    const { records, releaseB } = heldHomeHost({ 'home-a': 'ask', 'home-b': 'ask' })
    const homeBot = (id: string, chatSessionId: string): Bot => {
      const { permissionMode: _pinned, ...bot } = makeTestBot({
        id,
        agent: 'claude',
        chatSessionId
      })
      return bot
    }
    let bots: Bot[] = [
      { ...homeBot('bot-a', 'home-a'), homePermissionFollowed: { 'home-a': 'ask' } },
      homeBot('bot-b', 'home-b')
    ]
    let settings = { agentPermissionDefault: 'full-access' }
    const runtime = {
      bots: {
        list: () => bots,
        setHomePermissionFollowed: async (byBot: ReadonlyMap<string, BotHomeFollowChanges>) => {
          bots = bots.map((bot) => {
            const changes = byBot.get(bot.id)
            return changes ? { ...bot, homePermissionFollowed: homesFollowed(bot, changes) } : bot
          })
        }
      },
      ensureStructuredAgentSessionHost: async () => undefined,
      requireStore: () => ({ getSettings: () => settings })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
    const syncRuntime = runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
    try {
      const first = syncDefaultBotHomePermissions(syncRuntime)
      await vi.waitFor(() => expect(records.get('home-a')?.permissionMode).toBe('full-access'))
      settings = { agentPermissionDefault: 'ask' }
      const second = syncDefaultBotHomePermissions(syncRuntime)
      releaseB()
      await Promise.all([first, second])

      expect(records.get('home-a')?.permissionMode).toBe('ask')
      expect(bots[0]?.homePermissionFollowed).toEqual({ 'home-a': 'ask' })
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  it('keeps following Settings defaults after provider handoff converts an unsupported mode, while still marking manual picks', async () => {
    const records = new Map([
      [
        'home-converted',
        { provider: 'codex', permissionMode: 'ask', lease: { runtimeFence: null } }
      ],
      ['home-picked', { provider: 'codex', permissionMode: 'auto', lease: { runtimeFence: null } }]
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
    const homeBot = (id: string, chatSessionId: string): Bot => {
      const { permissionMode: _pinned, ...bot } = makeTestBot({
        id,
        agent: 'claude',
        chatSessionId
      })
      return { ...bot, homePermissionFollowed: { [chatSessionId]: 'accept-edits' } }
    }
    let bots: Bot[] = [
      homeBot('bot-converted', 'home-converted'),
      homeBot('bot-picked', 'home-picked')
    ]
    const runtime = {
      bots: {
        list: () => bots,
        setHomePermissionFollowed: async (byBot: ReadonlyMap<string, BotHomeFollowChanges>) => {
          bots = bots.map((bot) => {
            const changes = byBot.get(bot.id)
            return changes ? { ...bot, homePermissionFollowed: homesFollowed(bot, changes) } : bot
          })
        }
      },
      ensureStructuredAgentSessionHost: async () => undefined,
      requireStore: () => ({ getSettings: () => ({ agentPermissionDefault: 'full-access' }) })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host subset the sync reads.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    try {
      await syncDefaultBotHomePermissions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
      )
      expect(records.get('home-converted')?.permissionMode).toBe('full-access')
      expect(bots[0]?.homePermissionFollowed).toEqual({ 'home-converted': 'full-access' })
      expect(records.get('home-picked')?.permissionMode).toBe('auto')
      expect(bots[1]?.homePermissionFollowed).toEqual({ 'home-picked': 'picked' })
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  it('syncs bot permissions to existing group member sessions and prunes removed ones (#73013)', async () => {
    const memberMain = 'bot-group-member-main'
    const memberThread = 'bot-group-member-thread'
    const memberRemoved = 'bot-group-member-removed'
    const records = new Map([
      ['home-g', { provider: 'claude', permissionMode: 'ask', lease: { runtimeFence: null } }],
      [memberMain, { provider: 'claude', permissionMode: 'ask', lease: { runtimeFence: null } }],
      [memberThread, { provider: 'claude', permissionMode: 'ask', lease: { runtimeFence: null } }]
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
    let activeGroupSessions: readonly string[] = [memberMain, memberThread]
    let saved: Bot = {
      ...makeTestBot({ id: 'bot-g', agent: 'claude', chatSessionId: 'home-g' }),
      homePermissionFollowed: {
        'home-g': 'ask',
        [memberMain]: 'ask',
        [memberRemoved]: 'ask'
      }
    }
    const update = async (
      _id: string,
      edit: BotHostUpdates | ((c: Bot) => BotHostUpdates | null)
    ) => {
      const u = typeof edit === 'function' ? edit(saved) : edit
      saved = u ? { ...applyBotUpdates(saved, u), updatedAt: saved.updatedAt + 1 } : saved
      return saved
    }
    const runtime = {
      bots: {
        list: () => [saved],
        update,
        setHomePermissionFollowed: async (byBot: ReadonlyMap<string, BotHomeFollowChanges>) => {
          const changes = byBot.get(saved.id)
          saved = changes
            ? { ...saved, homePermissionFollowed: homesFollowed(saved, changes) }
            : saved
        }
      },
      ensureStructuredAgentSessionHost: async () => undefined,
      requireStore: () => ({ getSettings: () => ({ agentPermissionDefault: 'full-access' }) }),
      groupMemberSessionsByBot: () => new Map([[saved.id, activeGroupSessions]])
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host subset the sync reads.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext subset exercised by updateBot.
    const owner = { runtime } as unknown as RpcContext
    try {
      await updateBot({ botId: 'bot-g', updates: { permissionMode: 'auto' } }, owner)
      expect(records.get('home-g')?.permissionMode).toBe('auto')
      expect(records.get(memberMain)?.permissionMode).toBe('auto')
      expect(records.get(memberThread)?.permissionMode).toBe('auto')

      // Reset to default: Home and active group sessions move to Settings default; removed member entry is pruned.
      await updateBot({ botId: 'bot-g', updates: { permissionMode: null } }, owner)
      expect(records.get('home-g')?.permissionMode).toBe('full-access')
      expect(records.get(memberMain)?.permissionMode).toBe('full-access')
      expect(records.get(memberThread)?.permissionMode).toBe('full-access')
      expect(saved.homePermissionFollowed).toEqual({
        'home-g': 'full-access',
        [memberMain]: 'full-access',
        [memberThread]: 'full-access'
      })
      // Unrelated save without activeGroupSessionIds keeps active group entries intact.
      expect(homesFollowed(saved)).toEqual(saved.homePermissionFollowed)
      activeGroupSessions = [memberMain]
      await syncBotHomePermission(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
        runtime as unknown as Parameters<typeof syncBotHomePermission>[0],
        saved.id
      )
      expect(saved.homePermissionFollowed).toEqual({
        'home-g': 'full-access',
        [memberMain]: 'full-access'
      })
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  it('syncs Default bot group member sessions even without a Home chat and respects manual group picks (#73013)', async () => {
    const memberFollow = 'bot-group-member-follow'
    const memberPicked = 'bot-group-member-picked'
    const records = new Map([
      [memberFollow, { provider: 'claude', permissionMode: 'ask', lease: { runtimeFence: null } }],
      [memberPicked, { provider: 'claude', permissionMode: 'ask', lease: { runtimeFence: null } }]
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
      id: 'bot-no-home',
      agent: 'claude',
      chatSessionId: null
    })
    let saved: Bot = baseBot
    const botsPort = {
      list: () => [saved],
      setHomePermissionFollowed: async (byBot: ReadonlyMap<string, BotHomeFollowChanges>) => {
        const changes = byBot.get(saved.id)
        saved = changes
          ? { ...saved, homePermissionFollowed: homesFollowed(saved, changes) }
          : saved
      }
    }
    // Own bot sync write must NOT mark the group member session as manually picked.
    noteBotHomePermissionPicked(botsPort, memberFollow, `bot:${saved.id}`, (id) =>
      id === memberFollow || id === memberPicked ? saved.id : undefined
    )
    // User pick in the group composer marks only that member session as picked.
    noteBotHomePermissionPicked(botsPort, memberPicked, 'desktop:main', (id) =>
      id === memberFollow || id === memberPicked ? saved.id : undefined
    )
    await Promise.resolve()

    const runtime = {
      bots: botsPort,
      ensureStructuredAgentSessionHost: async () => undefined,
      requireStore: () => ({ getSettings: () => ({ agentPermissionDefault: 'auto' }) }),
      groupMemberSessionsByBot: () => new Map([[saved.id, [memberFollow, memberPicked]]])
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host subset the sync reads.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    try {
      await syncDefaultBotHomePermissions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
      )
      expect(records.get(memberFollow)?.permissionMode).toBe('auto')
      expect(records.get(memberPicked)?.permissionMode).toBe('ask')
      expect(saved.homePermissionFollowed).toEqual({
        [memberFollow]: 'auto',
        [memberPicked]: 'picked'
      })
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  it('preserves picked group entries across stale activeGroupSessionIds and reports unreadable group state (#75373)', async () => {
    const picked = 'bot-group-member-picked-stale'
    const removed = 'bot-group-member-removed-stale'
    const bot: Bot = {
      ...makeTestBot({ id: 'bot-stale', agent: 'claude', chatSessionId: 'home-stale' }),
      homePermissionFollowed: {
        'home-stale': 'ask',
        [picked]: 'picked',
        [removed]: 'ask'
      }
    }
    expect(homesFollowed(bot, { entries: {}, activeGroupSessionIds: [] })).toEqual({
      'home-stale': 'ask',
      [picked]: 'picked'
    })
    expect(homesFollowed(bot, { replace: true, entries: {}, activeGroupSessionIds: [] })).toEqual(
      undefined
    )

    // Missing receipts DB reports unreadable instead of an empty readable list.
    expect(
      await readBotGroupPermissionSessions({
        getExistingOrchestrationDbForReceipts: () => null
      })
    ).toEqual({ readable: false, byBotId: new Map() })

    // Absent/empty storage reports readable without instantiating a group runtime.
    const emptyDbRuntime = {
      getExistingOrchestrationDbForReceipts: () => ({
        botGroupStorageState: () => 'empty'
      })
    }
    expect(
      await readBotGroupPermissionSessions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow runtime stub covering only getExistingOrchestrationDbForReceipts.
        emptyDbRuntime as unknown as Parameters<typeof readBotGroupPermissionSessions>[0]
      )
    ).toEqual({ readable: true, byBotId: new Map() })

    // Legacy rows or strict-list errors mark the lookup unreadable so follow entries are not pruned.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WeakMap key stub cleaned up in finally.
    const fakeKey = {
      getExistingOrchestrationDbForReceipts: () => null
    } as unknown as OrcaRuntimeService
    try {
      botGroupRuntimes.set(
        fakeKey,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow BotGroupRuntime stub exercising store.list/legacy.
        {
          store: {
            list: () => [],
            legacy: () => [{ id: 'legacy-1' }]
          }
        } as unknown as BotGroupRuntime
      )
      expect(await readBotGroupPermissionSessions(fakeKey)).toEqual({
        readable: false,
        byBotId: new Map()
      })

      botGroupRuntimes.set(
        fakeKey,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow BotGroupRuntime stub simulating unreadable row error.
        {
          store: {
            list: () => {
              throw new Error('corrupt row')
            },
            legacy: () => []
          }
        } as unknown as BotGroupRuntime
      )
      expect(await readBotGroupPermissionSessions(fakeKey)).toEqual({
        readable: false,
        byBotId: new Map()
      })
    } finally {
      botGroupRuntimes.delete(fakeKey)
    }
  })

  it('guards storage checks and reads populated DB without creating a group runtime (#75373)', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(
        await readBotGroupPermissionSessions({
          getExistingOrchestrationDbForReceipts: () => {
            throw new Error('receipts getter failed')
          }
        })
      ).toEqual({ readable: false, byBotId: new Map() })

      const throwingStateRuntime = {
        getExistingOrchestrationDbForReceipts: () => ({
          botGroupStorageState: () => {
            throw new Error('storage state failed')
          }
        })
      }
      expect(
        await readBotGroupPermissionSessions(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow runtime stub covering throwing botGroupStorageState.
          throwingStateRuntime as unknown as Parameters<typeof readBotGroupPermissionSessions>[0]
        )
      ).toEqual({ readable: false, byBotId: new Map() })

      const strictCalls: (boolean | undefined)[] = []
      const groupRecord = {
        members: [{ botId: 'bot-a', sessionId: 'bot-group-member-main' }],
        threads: [{ members: [{ botId: 'bot-a', sessionId: 'bot-group-member-thread' }] }]
      }
      const populatedDbRuntime = {
        getExistingOrchestrationDbForReceipts: () => ({
          botGroupStorageState: () => 'populated' as const,
          listBotGroups: (strict?: boolean) => {
            strictCalls.push(strict)
            return [groupRecord]
          },
          listLegacyBotGroups: () => []
        })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WeakMap key stub checked for non-creation.
      const populatedKey = populatedDbRuntime as unknown as OrcaRuntimeService
      expect(await readBotGroupPermissionSessions(populatedKey)).toEqual({
        readable: true,
        byBotId: new Map([['bot-a', ['bot-group-member-main', 'bot-group-member-thread']]])
      })
      expect(strictCalls).toEqual([true])
      expect(botGroupRuntimes.has(populatedKey)).toBe(false)

      const legacyDbRuntime = {
        getExistingOrchestrationDbForReceipts: () => ({
          botGroupStorageState: () => 'populated' as const,
          listBotGroups: () => [groupRecord],
          listLegacyBotGroups: () => [{ id: 'legacy-1' }]
        })
      }
      expect(
        await readBotGroupPermissionSessions(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow runtime stub covering populated legacy row detection.
          legacyDbRuntime as unknown as Parameters<typeof readBotGroupPermissionSessions>[0]
        )
      ).toEqual({
        readable: false,
        byBotId: new Map([['bot-a', ['bot-group-member-main', 'bot-group-member-thread']]])
      })

      const failingListRuntime = {
        getExistingOrchestrationDbForReceipts: () => ({
          botGroupStorageState: () => 'populated' as const,
          listBotGroups: () => {
            throw new Error('corrupt row')
          },
          listLegacyBotGroups: () => []
        })
      }
      expect(
        await readBotGroupPermissionSessions(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow runtime stub covering throwing listBotGroups.
          failingListRuntime as unknown as Parameters<typeof readBotGroupPermissionSessions>[0]
        )
      ).toEqual({ readable: false, byBotId: new Map() })
    } finally {
      warnSpy.mockRestore()
    }
  })
})
