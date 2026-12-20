import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { Bot } from '../../shared/bot-types'
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  resolveConfiguredChatPermissionForSettings,
  type NewChatPermissionSettings
} from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_NOW,
  hostTestRestingOptionsRecord
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  commitProviderSwitchOnRecord,
  type ProviderSwitchHostContext
} from '../native-chat/agent-session-wire/operations/structured-agent-session-provider-switch-commit'
import { resolveQueuedSwitchPermission } from '../native-chat/agent-session-wire/operations/structured-agent-session-provider-switch-permission'
import { recordStructuredAgentSessionOptionIntent } from '../native-chat/agent-session-wire/options/structured-agent-session-option-intent'
import { commitAgentSessionProviderSwitch } from '../runtime/agent-session/records/agent-session-record-provider-switch'
import { replaceAgentSessionRecordOptions } from '../runtime/agent-session/records/agent-session-record-options'
import { homesFollowed, type BotHomeFollowChanges } from './bot-controller-store'
import {
  noteBotHomePermissionPicked,
  syncDefaultBotHomePermissions
} from './bot-home-permission-sync'
import { createBotProviderSwitchSync } from './bot-provider-switch-sync'
import { makeTestBot } from './bot.test-fixture'

describe('bot Home permission recovery after provider switches', () => {
  it('preserves the switch permission cap across startup and Settings sync when Codex has a broader override', async () => {
    let settings: NewChatPermissionSettings = {
      agentPermissionDefault: 'ask',
      agentPermissionOverrides: { codex: 'full-access' }
    }
    const { permissionMode: _pinned, ...baseBot } = makeTestBot({
      id: 'bot-cap',
      agent: 'claude',
      chatSessionId: 'home-cap'
    })
    let storedBot: Bot = { ...baseBot, homePermissionFollowed: { 'home-cap': 'ask' } }
    const outgoing = {
      ...hostTestRestingOptionsRecord('home-cap'),
      provider: 'claude' as const,
      permissionMode: 'ask'
    }
    const resolved = resolveQueuedSwitchPermission('codex', undefined, outgoing, (agent) =>
      resolveConfiguredChatPermissionForSettings(agent, settings)
    )
    expect(resolved).toEqual({ mode: 'ask', assignedByHost: true })

    const switched = commitAgentSessionProviderSwitch(outgoing, {
      provider: 'codex',
      accountHome: outgoing.accountHome,
      permissionMode: resolved.mode,
      permissionModeAssignedByHost: resolved.assignedByHost,
      now: HOST_TEST_NOW
    })
    const sync = createBotProviderSwitchSync({
      botOfRecord: () => storedBot,
      getSettings: () => settings,
      bots: {
        setHome: async (_id, _of, pointer) => {
          storedBot = {
            ...storedBot,
            homePermissionFollowed: homesFollowed(storedBot, {
              entries: { [pointer.sessionId]: pointer.followedMode ?? null }
            })
          }
          return storedBot
        }
      }
    })
    await sync(switched, 'claude', undefined, 'default-follow', resolved.assignedByHost)
    expect(storedBot.homePermissionFollowed).toEqual({ 'home-cap': 'picked' })
    expect(switched.permissionMode).toBe('ask')

    const records = new Map<string, AgentSessionRecord>([['home-cap', switched]])
    const setOption = vi.fn(
      async (_caller: unknown, params: { envelope: { sessionId: string }; value: string }) => {
        const current = records.get(params.envelope.sessionId)!
        records.set(params.envelope.sessionId, { ...current, permissionMode: params.value })
        return { ok: true }
      }
    )
    const host = {
      deps: {
        store: {
          readOnly: false,
          deletedChats: { hasSession: () => false },
          isSessionUnreadable: () => false,
          getRecord: (id: string) => records.get(id)
        }
      },
      mutations: { setOption }
    }
    const runtime = {
      bots: {
        list: () => [storedBot],
        setHomePermissionFollowed: async (byBot: ReadonlyMap<string, BotHomeFollowChanges>) => {
          const changes = byBot.get(storedBot.id)
          if (changes) {
            storedBot = { ...storedBot, homePermissionFollowed: homesFollowed(storedBot, changes) }
          }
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
      expect(records.get('home-cap')?.permissionMode).toBe('ask')
      expect(setOption).not.toHaveBeenCalled()

      settings = {
        agentPermissionDefault: 'auto',
        agentPermissionOverrides: { codex: 'full-access' }
      }
      await syncDefaultBotHomePermissions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
      )
      expect(records.get('home-cap')?.permissionMode).toBe('ask')
      expect(setOption).not.toHaveBeenCalled()
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  it('keeps un-capped Home switches following Settings while protecting switch-capped teammate Homes', async () => {
    let settings: NewChatPermissionSettings = {
      agentPermissionDefault: 'full-access',
      agentPermissionOverrides: { codex: 'own' }
    }
    const { permissionMode: _pinned, ...baseBot } = makeTestBot({
      id: 'bot-follow',
      agent: 'claude',
      chatSessionId: 'home-uncapped',
      shares: [
        {
          kind: 'account',
          shareId: 'share-alice',
          accountId: 'acct-alice',
          name: 'Alice',
          email: 'alice@example.com',
          addedAt: 1,
          homeSessionId: 'home-teammate-capped',
          homeAgent: { sessionId: 'home-teammate-capped', agent: 'claude' }
        }
      ]
    })
    let storedBot: Bot = {
      ...baseBot,
      homePermissionFollowed: {
        'home-uncapped': 'full-access',
        'home-teammate-capped': 'ask'
      }
    }
    const uncappedOutgoing = {
      ...hostTestRestingOptionsRecord('home-uncapped'),
      provider: 'claude' as const,
      permissionMode: 'full-access'
    }
    const uncappedResolved = resolveQueuedSwitchPermission(
      'codex',
      undefined,
      uncappedOutgoing,
      (agent) => resolveConfiguredChatPermissionForSettings(agent, settings)
    )
    expect(uncappedResolved).toEqual({ mode: 'own', assignedByHost: true })
    const uncappedSwitched = commitAgentSessionProviderSwitch(uncappedOutgoing, {
      provider: 'codex',
      accountHome: uncappedOutgoing.accountHome,
      permissionMode: uncappedResolved.mode,
      permissionModeAssignedByHost: uncappedResolved.assignedByHost,
      now: HOST_TEST_NOW
    })

    const teammateOutgoing = {
      ...hostTestRestingOptionsRecord('home-teammate-capped'),
      provider: 'claude' as const,
      permissionMode: 'ask'
    }
    const teammateResolved = resolveQueuedSwitchPermission(
      'codex',
      undefined,
      teammateOutgoing,
      (agent) => resolveConfiguredChatPermissionForSettings(agent, settings)
    )
    expect(teammateResolved).toEqual({ mode: 'ask', assignedByHost: true })
    const teammateSwitched = commitAgentSessionProviderSwitch(teammateOutgoing, {
      provider: 'codex',
      accountHome: teammateOutgoing.accountHome,
      permissionMode: teammateResolved.mode,
      permissionModeAssignedByHost: teammateResolved.assignedByHost,
      now: HOST_TEST_NOW + 1
    })

    const applyFollowed = async (byBot: ReadonlyMap<string, BotHomeFollowChanges>) => {
      const changes = byBot.get(storedBot.id)
      if (changes) {
        storedBot = { ...storedBot, homePermissionFollowed: homesFollowed(storedBot, changes) }
      }
    }
    const sync = createBotProviderSwitchSync({
      botOfRecord: () => storedBot,
      getSettings: () => settings,
      bots: {
        setHome: async (_id, _of, pointer) => {
          storedBot = {
            ...storedBot,
            homePermissionFollowed: homesFollowed(storedBot, {
              entries: { [pointer.sessionId]: pointer.followedMode ?? null }
            })
          }
          return storedBot
        },
        setHomePermissionFollowed: applyFollowed
      }
    })
    await sync(
      uncappedSwitched,
      'claude',
      undefined,
      'default-follow',
      uncappedResolved.assignedByHost
    )
    await sync(teammateSwitched, 'claude', undefined, undefined, teammateResolved.assignedByHost)
    expect(storedBot.homePermissionFollowed).toEqual({
      'home-uncapped': 'own',
      'home-teammate-capped': 'picked'
    })

    const records = new Map<string, AgentSessionRecord>([
      ['home-uncapped', uncappedSwitched],
      ['home-teammate-capped', teammateSwitched]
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
          records.set(params.envelope.sessionId, { ...current, permissionMode: params.value })
          return { ok: true }
        }
      }
    }
    const runtime = {
      bots: {
        list: () => [storedBot],
        setHomePermissionFollowed: applyFollowed
      },
      ensureStructuredAgentSessionHost: async () => undefined,
      requireStore: () => ({ getSettings: () => settings })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host subset the sync reads.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    try {
      settings = {
        agentPermissionDefault: 'full-access',
        agentPermissionOverrides: { codex: 'ask' }
      }
      await syncDefaultBotHomePermissions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
      )
      expect(records.get('home-uncapped')?.permissionMode).toBe('ask')
      expect(storedBot.homePermissionFollowed?.['home-uncapped']).toBe('ask')
      expect(records.get('home-teammate-capped')?.permissionMode).toBe('ask')
      expect(storedBot.homePermissionFollowed?.['home-teammate-capped']).toBe('picked')

      settings = {
        agentPermissionDefault: 'full-access',
        agentPermissionOverrides: { codex: 'full-access' }
      }
      await syncDefaultBotHomePermissions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
      )
      expect(records.get('home-uncapped')?.permissionMode).toBe('full-access')
      expect(records.get('home-teammate-capped')?.permissionMode).toBe('ask')
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  it('rechecks switch permissions right before commit and preserves the outgoing cap', async () => {
    const makeCtx = (
      record: ReturnType<typeof hostTestRestingOptionsRecord>,
      onJournalRead: () => void
    ) => {
      const updateRecord = vi.fn(
        async (_id: string, cmd: { commit: { permissionMode?: string } }) => ({
          ...record,
          provider: 'codex' as const,
          permissionMode: cmd.commit.permissionMode
        })
      )
      const ctx = {
        deps: {
          store: {
            getRecord: () => record,
            getConversation: () => null,
            updateRecord
          },
          agents: { definition: () => null }
        },
        now: () => HOST_TEST_NOW,
        publish: vi.fn(),
        publishWorkChanged: vi.fn(),
        clearPromptSuggestion: vi.fn()
      }
      const session = {
        journal: {
          reads: {
            continuationContext: async () => {
              onJournalRead()
              return { hasConversationHistory: false }
            }
          },
          queuedMessages: {
            pauses: async () => []
          }
        },
        params: { envelope: { clientOperationId: 'op-1' } }
      }
      return {
        updateRecord,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the commit helper reads only these stubbed context fields.
        ctx: ctx as unknown as ProviderSwitchHostContext,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the commit helper reads only journal.reads and params.envelope.
        session: session as unknown as Parameters<typeof commitProviderSwitchOnRecord>[2]
      }
    }

    // Tightening override during awaits aborts commit before updateRecord.
    let tighteningSettings: NewChatPermissionSettings = {
      agentPermissionDefault: 'full-access',
      agentPermissionOverrides: { codex: 'full-access' }
    }
    const ownRecord = {
      ...hostTestRestingOptionsRecord('home-tighten'),
      provider: 'claude' as const,
      permissionMode: 'own'
    }
    const recheckTighten = (current: AgentSessionRecord) =>
      resolveQueuedSwitchPermission('codex', undefined, current, (agent) =>
        resolveConfiguredChatPermissionForSettings(agent, tighteningSettings)
      )
    const initialTighten = recheckTighten(ownRecord)
    expect(initialTighten).toEqual({ mode: 'full-access', assignedByHost: true })
    const tightenHarness = makeCtx(ownRecord, () => {
      tighteningSettings = {
        agentPermissionDefault: 'full-access',
        agentPermissionOverrides: { codex: 'ask' }
      }
    })
    const aborted = await commitProviderSwitchOnRecord(
      tightenHarness.ctx,
      ownRecord.sessionId,
      tightenHarness.session,
      ownRecord,
      {
        provider: 'codex',
        accountHome: ownRecord.accountHome,
        permissionMode: initialTighten.mode,
        permissionModeAssignedByHost: initialTighten.assignedByHost,
        recheckPermission: recheckTighten
      }
    )
    expect(aborted).toBeNull()
    expect(tightenHarness.updateRecord).not.toHaveBeenCalled()

    // Widening override during awaits keeps the outgoing ask cap and commits ask.
    let wideningSettings: NewChatPermissionSettings = {
      agentPermissionDefault: 'ask',
      agentPermissionOverrides: { codex: 'accept-edits' }
    }
    const askRecord = {
      ...hostTestRestingOptionsRecord('home-widen'),
      provider: 'claude' as const,
      permissionMode: 'ask'
    }
    const recheckWiden = (current: AgentSessionRecord) =>
      resolveQueuedSwitchPermission('codex', undefined, current, (agent) =>
        resolveConfiguredChatPermissionForSettings(agent, wideningSettings)
      )
    const initialWiden = recheckWiden(askRecord)
    expect(initialWiden).toEqual({ mode: 'ask', assignedByHost: true })
    const widenHarness = makeCtx(askRecord, () => {
      wideningSettings = {
        agentPermissionDefault: 'ask',
        agentPermissionOverrides: { codex: 'full-access' }
      }
    })
    const committed = await commitProviderSwitchOnRecord(
      widenHarness.ctx,
      askRecord.sessionId,
      widenHarness.session,
      askRecord,
      {
        provider: 'codex',
        accountHome: askRecord.accountHome,
        permissionMode: initialWiden.mode,
        permissionModeAssignedByHost: initialWiden.assignedByHost,
        recheckPermission: recheckWiden
      }
    )
    expect(committed?.permissionMode).toBe('ask')
    expect(widenHarness.updateRecord).toHaveBeenCalledTimes(1)
  })

  it('refuses a stale automatic follow write after a concurrent manual pick on the same provider', async () => {
    const sessionId = 'home-race'
    const records = new Map<string, AgentSessionRecord>([
      [
        sessionId,
        {
          ...hostTestRestingOptionsRecord(sessionId),
          provider: 'claude' as const,
          permissionMode: 'auto'
        }
      ]
    ])
    const { permissionMode: _pinned, ...baseBot } = makeTestBot({
      id: 'bot-race',
      agent: 'claude',
      chatSessionId: sessionId
    })
    let bots: Bot[] = [{ ...baseBot, homePermissionFollowed: { [sessionId]: 'auto' } }]
    const optionDeps = {
      store: {
        getRecord: (id: string) => records.get(id) ?? null,
        replaceSessionOptions: async (
          args: Parameters<typeof replaceAgentSessionRecordOptions>[1]
        ) => {
          const current = records.get(args.sessionId)!
          const next = replaceAgentSessionRecordOptions(current, args)
          records.set(args.sessionId, next)
          return next
        },
        updateRecord: vi.fn(async () => records.get(sessionId)!)
      },
      agents: { definition: () => ({ restingOptions: { acceptsKey: () => false } }) }
    }
    const runtime = {
      bots: {
        list: () => bots,
        setHomePermissionFollowed: async (byBot: ReadonlyMap<string, BotHomeFollowChanges>) => {
          // Delay persistence so the manual pick commits before the follow map finishes updating.
          await Promise.resolve()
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
        getSettings: () => ({ agentPermissionDefault: 'full-access' as const })
      })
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
          caller: {
            preservePermissionOrigin?: boolean
            authorizePermissionWrite?: (record: AgentSessionRecord) => boolean
          },
          params: {
            envelope: { sessionId: string; expectedRuntimeFence: number | null }
            key: string
            value: string
          }
        ) => {
          const manual = await recordStructuredAgentSessionOptionIntent(
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the helper reads only store and agents methods stubbed above.
            optionDeps as unknown as Parameters<typeof recordStructuredAgentSessionOptionIntent>[0],
            {
              sessionId,
              fence: records.get(sessionId)!.lease.runtimeFence,
              publish: vi.fn(),
              now: () => HOST_TEST_NOW + 1
            },
            { key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID, value: 'ask' }
          )
          expect(manual.ok).toBe(true)
          noteBotHomePermissionPicked(runtime.bots, sessionId, 'desktop-user')
          return recordStructuredAgentSessionOptionIntent(
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the helper reads only store and agents methods stubbed above.
            optionDeps as unknown as Parameters<typeof recordStructuredAgentSessionOptionIntent>[0],
            {
              sessionId,
              fence: records.get(sessionId)!.lease.runtimeFence,
              publish: vi.fn(),
              now: () => HOST_TEST_NOW + 2
            },
            params,
            {
              readsWithoutModel: true,
              preservePermissionOrigin: caller.preservePermissionOrigin,
              authorizePermissionWrite: caller.authorizePermissionWrite
            }
          )
        }
      }
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host subset the sync reads.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    try {
      await syncDefaultBotHomePermissions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
      )
      await Promise.resolve()
      expect(records.get(sessionId)?.permissionMode).toBe('ask')
      expect(bots[0]?.homePermissionFollowed).toEqual({ [sessionId]: 'picked' })
    } finally {
      warn.mockRestore()
      setStructuredAgentSessionHost(null)
    }
  })

  it('preserves permissionModeSwitchedFrom on bot-sync writes so interrupted recovery stays retryable', async () => {
    const base = {
      ...hostTestRestingOptionsRecord('home-crash'),
      provider: 'claude' as const,
      permissionMode: 'full-access',
      permissionModeSwitchedFrom: ['own']
    }
    const preserved = replaceAgentSessionRecordOptions(base, {
      sessionId: base.sessionId,
      fence: base.lease.runtimeFence,
      permissionMode: 'ask',
      preserveSwitchedFrom: true,
      now: HOST_TEST_NOW + 1
    })
    expect(preserved.permissionModeSwitchedFrom).toEqual(['own', 'full-access'])

    const cleared = replaceAgentSessionRecordOptions(preserved, {
      sessionId: preserved.sessionId,
      fence: preserved.lease.runtimeFence,
      permissionMode: 'own',
      now: HOST_TEST_NOW + 2
    })
    expect(cleared.permissionModeSwitchedFrom).toBeUndefined()

    // End-to-end crash boundary: Claude(full-access) -> Codex(own) -> Claude(ask, save lost)
    // -> Settings=full-access writes full-access with preserveSwitchedFrom and drops saveFollowed
    // -> Settings=ask must still update Home instead of treating full-access as a manual pick.
    const toCodex = commitAgentSessionProviderSwitch(
      {
        ...hostTestRestingOptionsRecord('home-interrupted'),
        provider: 'claude' as const,
        permissionMode: 'full-access'
      },
      {
        provider: 'codex',
        accountHome: hostTestRestingOptionsRecord('home-interrupted').accountHome,
        permissionMode: 'own',
        permissionModeAssignedByHost: true,
        now: HOST_TEST_NOW
      }
    )
    const backToClaudeAsk = commitAgentSessionProviderSwitch(toCodex, {
      provider: 'claude',
      accountHome: toCodex.accountHome,
      permissionMode: 'ask',
      permissionModeAssignedByHost: true,
      now: HOST_TEST_NOW + 1
    })
    const records = new Map<string, AgentSessionRecord>([['home-interrupted', backToClaudeAsk]])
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
          caller: { preservePermissionOrigin?: boolean },
          params: { envelope: { sessionId: string }; value: string }
        ) => {
          const current = records.get(params.envelope.sessionId)!
          records.set(
            params.envelope.sessionId,
            replaceAgentSessionRecordOptions(current, {
              sessionId: current.sessionId,
              fence: current.lease.runtimeFence,
              permissionMode: params.value,
              preserveSwitchedFrom: caller.preservePermissionOrigin,
              now: HOST_TEST_NOW + 2
            })
          )
          return { ok: true }
        }
      }
    }
    const { permissionMode: _pinned, ...baseBot } = makeTestBot({
      id: 'bot-interrupted',
      agent: 'claude',
      chatSessionId: 'home-interrupted'
    })
    let bots: Bot[] = [{ ...baseBot, homePermissionFollowed: { 'home-interrupted': 'own' } }]
    let currentDefault: 'full-access' | 'ask' = 'full-access'
    let failSave = true
    const runtime = {
      bots: {
        list: () => bots,
        setHomePermissionFollowed: async (byBot: ReadonlyMap<string, BotHomeFollowChanges>) => {
          if (failSave) {
            throw new Error('simulated crash before saveFollowed')
          }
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
        getSettings: () => ({ agentPermissionDefault: currentDefault })
      })
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host subset the sync reads.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    try {
      await syncDefaultBotHomePermissions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
      )
      expect(records.get('home-interrupted')?.permissionMode).toBe('full-access')
      expect(records.get('home-interrupted')?.permissionModeSwitchedFrom).toContain('own')
      expect(bots[0]?.homePermissionFollowed).toEqual({ 'home-interrupted': 'own' })

      failSave = false
      currentDefault = 'ask'
      await syncDefaultBotHomePermissions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime subset the sync reads.
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
      )
      expect(records.get('home-interrupted')?.permissionMode).toBe('ask')
      expect(bots[0]?.homePermissionFollowed).toEqual({ 'home-interrupted': 'ask' })
    } finally {
      warn.mockRestore()
      setStructuredAgentSessionHost(null)
    }
  })
})
