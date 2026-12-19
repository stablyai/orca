import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { applyBotUpdates, type BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { updateBot } from '../runtime/rpc/methods/bots-update'
import { syncBotHomePermission, syncDefaultBotHomePermissions } from './bot-home-permission-sync'
import { homesFollowed, type BotHomeFollowChanges } from './bot-controller-store'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type { RpcContext } from '../runtime/rpc/core'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { makeTestBot } from './bot.test-fixture'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW,
  hostTestRestingOptionsRecord
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { commitAgentSessionProviderSwitch } from '../runtime/agent-session/records/agent-session-record-provider-switch'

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

  it('keeps following Settings defaults after switching to Codex under a per-agent own override', async () => {
    const records = new Map([
      [
        'home-override',
        {
          provider: 'codex',
          permissionMode: 'own',
          permissionModeSwitchedFrom: ['full-access'],
          lease: { runtimeFence: null }
        }
      ]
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
    const { permissionMode: _pinned, ...bot } = makeTestBot({
      id: 'bot-override',
      agent: 'claude',
      chatSessionId: 'home-override'
    })
    let bots: Bot[] = [{ ...bot, homePermissionFollowed: { 'home-override': 'full-access' } }]
    const runtime = {
      bots: {
        list: () => bots,
        setHomePermissionFollowed: async (byBot: ReadonlyMap<string, BotHomeFollowChanges>) => {
          bots = bots.map((entry) => {
            const changes = byBot.get(entry.id)
            return changes
              ? { ...entry, homePermissionFollowed: homesFollowed(entry, changes) }
              : entry
          })
        }
      },
      ensureStructuredAgentSessionHost: async () => undefined,
      requireStore: () => ({
        getSettings: () => ({
          agentPermissionDefault: 'full-access',
          agentPermissionOverrides: { codex: 'own' }
        })
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host subset the sync reads.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    try {
      await syncDefaultBotHomePermissions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
      )
      expect(records.get('home-override')?.permissionMode).toBe('own')
      expect(bots[0]?.homePermissionFollowed).toEqual({ 'home-override': 'own' })
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  it('recovers a host-switched Default Home using permissionModeSwitchedFrom even after Settings change', async () => {
    const records = new Map<
      string,
      {
        provider: string
        permissionMode: string
        permissionModeSwitchedFrom?: readonly string[]
        lease: { runtimeFence: null }
      }
    >([
      [
        'home-recovered',
        {
          provider: 'codex',
          permissionMode: 'own',
          permissionModeSwitchedFrom: ['full-access'],
          lease: { runtimeFence: null }
        }
      ],
      [
        'home-manual',
        {
          provider: 'codex',
          permissionMode: 'own',
          lease: { runtimeFence: null }
        }
      ]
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
          const rec = records.get(params.envelope.sessionId)!
          rec.permissionMode = params.value
          delete rec.permissionModeSwitchedFrom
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
      return { ...bot, homePermissionFollowed: { [chatSessionId]: 'full-access' } }
    }
    let bots: Bot[] = [
      homeBot('bot-recovered', 'home-recovered'),
      homeBot('bot-manual', 'home-manual')
    ]
    const runtime = {
      bots: {
        list: () => bots,
        setHomePermissionFollowed: async (byBot: ReadonlyMap<string, BotHomeFollowChanges>) => {
          bots = bots.map((entry) => {
            const changes = byBot.get(entry.id)
            return changes
              ? { ...entry, homePermissionFollowed: homesFollowed(entry, changes) }
              : entry
          })
        }
      },
      ensureStructuredAgentSessionHost: async () => undefined,
      requireStore: () => ({
        getSettings: () => ({
          agentPermissionDefault: 'full-access',
          agentPermissionOverrides: { codex: 'ask' }
        })
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host subset the sync reads.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    try {
      await syncDefaultBotHomePermissions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
      )
      expect(records.get('home-recovered')?.permissionMode).toBe('ask')
      expect(bots[0]?.homePermissionFollowed).toEqual({ 'home-recovered': 'ask' })
      expect(records.get('home-manual')?.permissionMode).toBe('own')
      expect(bots[1]?.homePermissionFollowed).toEqual({ 'home-manual': 'picked' })
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  it('does not reclaim a manual restriction without switch provenance even when it matches a Settings override', async () => {
    const records = new Map([
      [
        'home-restricted',
        { provider: 'codex', permissionMode: 'ask', lease: { runtimeFence: null } }
      ]
    ])
    let settings: {
      agentPermissionDefault: 'full-access'
      agentPermissionOverrides?: { codex: 'ask' }
    } = {
      agentPermissionDefault: 'full-access',
      agentPermissionOverrides: { codex: 'ask' }
    }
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
    const { permissionMode: _pinned, ...bot } = makeTestBot({
      id: 'bot-restricted',
      agent: 'claude',
      chatSessionId: 'home-restricted'
    })
    let bots: Bot[] = [{ ...bot, homePermissionFollowed: { 'home-restricted': 'full-access' } }]
    const runtime = {
      bots: {
        list: () => bots,
        setHomePermissionFollowed: async (byBot: ReadonlyMap<string, BotHomeFollowChanges>) => {
          bots = bots.map((entry) => {
            const changes = byBot.get(entry.id)
            return changes
              ? { ...entry, homePermissionFollowed: homesFollowed(entry, changes) }
              : entry
          })
        }
      },
      ensureStructuredAgentSessionHost: async () => undefined,
      requireStore: () => ({ getSettings: () => settings })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host subset the sync reads.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    try {
      await syncDefaultBotHomePermissions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
      )
      expect(records.get('home-restricted')?.permissionMode).toBe('ask')
      expect(bots[0]?.homePermissionFollowed).toEqual({ 'home-restricted': 'picked' })

      settings = { agentPermissionDefault: 'full-access' }
      await syncDefaultBotHomePermissions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
      )
      expect(records.get('home-restricted')?.permissionMode).toBe('ask')
      expect(bots[0]?.homePermissionFollowed).toEqual({ 'home-restricted': 'picked' })
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  it('preserves prior host-assigned switch provenance across repeated switches during recovery', async () => {
    const startRoundTrip = {
      ...hostTestRestingOptionsRecord('home-round-trip'),
      provider: 'claude' as const,
      permissionMode: 'full-access'
    }
    const roundTripToCodex = commitAgentSessionProviderSwitch(startRoundTrip, {
      provider: 'codex',
      accountHome: startRoundTrip.accountHome,
      permissionMode: 'own',
      permissionModeAssignedByHost: true,
      now: HOST_TEST_NOW
    })
    const roundTripBackToClaude = commitAgentSessionProviderSwitch(roundTripToCodex, {
      provider: 'claude',
      accountHome: startRoundTrip.accountHome,
      permissionMode: 'full-access',
      permissionModeAssignedByHost: true,
      now: HOST_TEST_NOW + 1
    })
    expect(roundTripBackToClaude.permissionModeSwitchedFrom).toEqual(['own'])

    const startChain = {
      ...hostTestRestingOptionsRecord('home-chain'),
      provider: 'claude' as const,
      permissionMode: 'full-access'
    }
    const chainToAuto = commitAgentSessionProviderSwitch(startChain, {
      provider: 'codex',
      accountHome: startChain.accountHome,
      permissionMode: 'auto',
      permissionModeAssignedByHost: true,
      now: HOST_TEST_NOW
    })
    const chainToAsk = commitAgentSessionProviderSwitch(chainToAuto, {
      provider: 'claude',
      accountHome: startChain.accountHome,
      permissionMode: 'ask',
      permissionModeAssignedByHost: true,
      now: HOST_TEST_NOW + 1
    })
    expect(chainToAsk.permissionModeSwitchedFrom).toEqual(['full-access', 'auto'])

    const startPiHop = {
      ...hostTestRestingOptionsRecord('home-pi-hop'),
      provider: 'claude' as const,
      permissionMode: 'full-access'
    }
    const piHopMiddle = commitAgentSessionProviderSwitch(startPiHop, {
      provider: 'pi',
      accountHome: startPiHop.accountHome,
      permissionModeAssignedByHost: true,
      now: HOST_TEST_NOW
    })
    const piHopToCodex = commitAgentSessionProviderSwitch(piHopMiddle, {
      provider: 'codex',
      accountHome: startPiHop.accountHome,
      permissionMode: 'own',
      permissionModeAssignedByHost: true,
      now: HOST_TEST_NOW + 1
    })
    expect(piHopMiddle.permissionModeSwitchedFrom).toEqual(['full-access'])
    expect(piHopToCodex.permissionModeSwitchedFrom).toEqual(['full-access'])

    const records = new Map([
      ['home-round-trip', roundTripBackToClaude],
      ['home-chain', chainToAsk],
      ['home-pi-hop', piHopToCodex]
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
          const current = records.get(params.envelope.sessionId)!
          const { permissionModeSwitchedFrom: _cleared, ...rest } = current
          records.set(params.envelope.sessionId, { ...rest, permissionMode: params.value })
          return { ok: true }
        }
      }
    }
    const homeBot = (
      id: string,
      chatSessionId: string,
      followed: 'full-access' | 'own' | 'auto'
    ): Bot => {
      const { permissionMode: _pinned, ...bot } = makeTestBot({
        id,
        agent: 'claude',
        chatSessionId
      })
      return { ...bot, homePermissionFollowed: { [chatSessionId]: followed } }
    }
    let bots: Bot[] = [
      homeBot('bot-round-trip', 'home-round-trip', 'own'),
      homeBot('bot-chain', 'home-chain', 'auto'),
      homeBot('bot-pi-hop', 'home-pi-hop', 'full-access')
    ]
    const runtime = {
      bots: {
        list: () => bots,
        setHomePermissionFollowed: async (byBot: ReadonlyMap<string, BotHomeFollowChanges>) => {
          bots = bots.map((entry) => {
            const changes = byBot.get(entry.id)
            return changes
              ? { ...entry, homePermissionFollowed: homesFollowed(entry, changes) }
              : entry
          })
        }
      },
      ensureStructuredAgentSessionHost: async () => undefined,
      requireStore: () => ({
        getSettings: () => ({ agentPermissionDefault: 'ask' })
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host subset the sync reads.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    try {
      await syncDefaultBotHomePermissions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
      )
      expect(records.get('home-round-trip')?.permissionMode).toBe('ask')
      expect(bots[0]?.homePermissionFollowed).toEqual({ 'home-round-trip': 'ask' })
      expect(records.get('home-chain')?.permissionMode).toBe('ask')
      expect(bots[1]?.homePermissionFollowed).toEqual({ 'home-chain': 'ask' })
      expect(records.get('home-pi-hop')?.permissionMode).toBe('ask')
      expect(bots[2]?.homePermissionFollowed).toEqual({ 'home-pi-hop': 'ask' })
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })
})
