import { describe, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { botModelRelayMatchedSlot } from '#shared/bots/bot-model-relay-match'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { makeTestBot } from './core/bot.test-fixture'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { BotModelRelayController } from './bot-model-relay-controller'
import { BotModelRelayStore, type ModelRelayStoreIo } from './bot-model-relay-store'
import {
  createBotDefaultTargetResolver,
  createBotProviderSwitchSync,
  createBotSessionChoiceSync
} from './chats/bot-provider-switch-sync'
import { keepSessionPicksOnBot } from './chats/bot-session-option-picks'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'

describe('bot model relay composer sync and Model 1 protection', () => {
  it('syncs matched slots across switch/option/staged paths, protects Model 1 on temporary override, and keeps resolver aligned', async () => {
    const bot = makeTestBot({
      id: 'bot-relay-sync',
      agent: 'codex',
      launch: { model: 'model-primary', options: { effort: 'high' } },
      chatSessionId: 'session-1',
      chatAgent: 'claude',
      modelRelay: {
        enabled: false,
        backups: [
          {
            slot: 2,
            enabled: true,
            agent: 'claude',
            launch: { model: 'model-backup', options: { effort: 'medium' } }
          },
          {
            slot: 3,
            enabled: true,
            agent: 'opencode',
            launch: { model: 'model-fallback', options: { effort: 'high' } }
          }
        ]
      }
    })
    const io: ModelRelayStoreIo = { read: () => null, write: async () => {} }
    const store = new BotModelRelayStore(io, () => 10_000)
    const syncCalls: { botId: string; from: number; to: number }[] = []
    const controller = new BotModelRelayController({
      bots: () => [bot],
      store,
      onActiveSlotChanged: (botId, from, to) => {
        syncCalls.push({ botId, from, to })
      },
      now: () => 10_000,
      tickMs: 60 * 60_000,
      log: () => {}
    })
    const homeAgentUpdates: unknown[] = []
    const sharedDeps = {
      botOfRecord: () => bot,
      relaySetup: (entry: Bot) => controller.effectiveSetup(entry),
      relayOverride: (entry: Bot) => controller.readState(entry.id).override,
      observeRelayHomeRun: (
        botId: string,
        sessionId: string,
        run: { agent: Bot['agent']; options?: Readonly<Record<string, string>> }
      ) => controller.observeOwnerHomeRun(botId, sessionId, run)
    }
    const onProviderSwitched = createBotProviderSwitchSync({
      ...sharedDeps,
      bots: {
        setHome: async (_botId, _of, _home, agentUpdate) => {
          homeAgentUpdates.push(agentUpdate)
          return bot
        }
      }
    })
    const onSessionChoiceChanged = createBotSessionChoiceSync(sharedDeps)
    const resolveDefault = createBotDefaultTargetResolver({
      ...sharedDeps,
      getSettings: () => ({})
    })

    try {
      await controller.switchSlot(bot.id, 3)
      expect(controller.readState(bot.id).activeSlot).toBe(3)
      expect(syncCalls).toHaveLength(1)

      await onSessionChoiceChanged(
        {
          ...agentSessionRecordFixture({ sessionId: 'session-1', provider: 'claude' }),
          stagedTargetSelection: {
            agent: 'opencode',
            options: { model: 'model-temp' }
          }
        },
        'target-selection'
      )
      expect(controller.readState(bot.id).override).toMatchObject({
        agent: 'opencode',
        launch: { model: 'model-temp' },
        sessionId: 'session-1'
      })
      expect(syncCalls).toHaveLength(1)

      const tempRecord = {
        ...agentSessionRecordFixture({ sessionId: 'session-1', provider: 'opencode' }),
        options: { model: 'model-temp' }
      }
      await onProviderSwitched(tempRecord, 'claude', { by: 'host' })
      expect(homeAgentUpdates).toEqual([undefined])
      expect(bot.agent).toBe('codex')
      expect(bot.launch).toEqual({ model: 'model-primary', options: { effort: 'high' } })
      expect(controller.readState(bot.id).override?.launch?.model).toBe('model-temp')
      expect(resolveDefault(tempRecord)).toBeUndefined()

      // Same-engine option pick with mismatched effort remains a temporary override.
      await onSessionChoiceChanged(
        { ...tempRecord, options: { model: 'model-fallback', effort: 'low' } },
        'options'
      )
      expect(controller.readState(bot.id).override?.launch).toEqual({
        model: 'model-fallback',
        options: { effort: 'low' }
      })

      // Exact (agent, model, effort) match for slot 3 clears override without feedback loops.
      await onSessionChoiceChanged(
        { ...tempRecord, options: { model: 'model-fallback', effort: 'high' } },
        'options'
      )
      expect(controller.readState(bot.id).override).toBeUndefined()
      expect(controller.readState(bot.id).activeSlot).toBe(3)
      expect(syncCalls).toHaveLength(1)

      // Cross-engine pick matching Model 1 syncs activeSlot=1 without rewriting Model 1.
      const primaryRecord = {
        ...agentSessionRecordFixture({ sessionId: 'session-1', provider: 'codex' }),
        options: { model: 'model-primary', effort: 'high' }
      }
      await onProviderSwitched(primaryRecord, 'opencode', { by: 'host' })
      expect(homeAgentUpdates).toEqual([undefined, undefined])
      expect(controller.readState(bot.id).activeSlot).toBe(1)
      expect(controller.readState(bot.id).manual).toBeUndefined()
      expect(controller.readState(bot.id).override).toBeUndefined()
      expect(syncCalls).toHaveLength(1)

      // Switching back to slot 1 from panel clears temporary override and restores default routing.
      await onProviderSwitched(tempRecord, 'codex', { by: 'host' })
      expect(controller.readState(bot.id).override?.launch?.model).toBe('model-temp')
      await controller.switchSlot(bot.id, 1)
      expect(controller.readState(bot.id).override).toBeUndefined()
      expect(resolveDefault(tempRecord)).toMatchObject({
        agent: 'codex',
        options: { model: 'model-primary', effort: 'high' }
      })

      // Slot without explicit effort matches provider default or omitted effort, never a non-default pick.
      const effortOmittedBot = makeTestBot({
        agent: 'claude',
        launch: { model: 'model-primary' },
        modelRelay: {
          enabled: false,
          backups: [{ slot: 2, enabled: true, agent: 'codex', launch: { model: 'model-backup' } }]
        }
      })
      expect(
        botModelRelayMatchedSlot(effortOmittedBot, {
          agent: 'claude',
          options: { model: 'model-primary', effort: 'medium' }
        })
      ).toBeNull()
      expect(
        botModelRelayMatchedSlot(effortOmittedBot, {
          agent: 'claude',
          options: { model: 'model-primary', effort: 'high' }
        })
      ).toBe(1)
      expect(
        botModelRelayMatchedSlot(effortOmittedBot, {
          agent: 'claude',
          options: { model: 'model-primary' }
        })
      ).toBe(1)

      // Teammate option/target picks in the owner Home Chat must not mutate bot-wide relay state.
      const sharedBot = makeTestBot({
        ...bot,
        shares: [
          {
            kind: 'account',
            shareId: 'share-1',
            accountId: 'teammate-1',
            email: 'teammate@example.com',
            name: 'Teammate',
            addedAt: 1000
          }
        ]
      })
      const sharedChoiceSync = createBotSessionChoiceSync({
        ...sharedDeps,
        botOfRecord: () => sharedBot
      })
      await sharedChoiceSync(
        {
          ...agentSessionRecordFixture({ sessionId: 'session-1', provider: 'codex' }),
          stagedTargetSelection: { agent: 'opencode', options: { model: 'model-teammate' } }
        },
        'target-selection',
        'paired-device:teammate-dev',
        { callerKey: 'paired-device:teammate-dev', isBotShareCaller: true }
      )
      expect(controller.readState(bot.id).override).toBeUndefined()
      await sharedChoiceSync(
        {
          ...agentSessionRecordFixture({ sessionId: 'session-1', provider: 'codex' }),
          options: { model: 'model-teammate' }
        },
        'options',
        'paired-device:teammate-dev',
        {
          callerKey: 'paired-device:teammate-dev',
          typedBy: { by: 'device', deviceId: 'teammate-dev', own: false }
        }
      )
      expect(controller.readState(bot.id).override).toBeUndefined()
    } finally {
      controller.dispose()
    }
  })

  it('protects Model 1 in keepSessionPicksOnBot when relay is configured and preserves default behavior when unconfigured', async () => {
    const relayBot = makeTestBot({
      id: 'bot-with-relay',
      agent: 'codex',
      launch: { model: 'model-primary' },
      folderWorkspaceId: 'fw-relay',
      chatSessionId: 'session-relay',
      modelRelay: {
        enabled: false,
        backups: [{ slot: 2, enabled: true, agent: 'claude', launch: { model: 'model-backup' } }]
      }
    })
    const plainBot = makeTestBot({
      id: 'bot-plain',
      agent: 'codex',
      launch: { model: 'model-primary' },
      folderWorkspaceId: 'fw-plain',
      chatSessionId: 'session-plain'
    })
    const records = new Map([
      [
        'session-relay',
        agentSessionRecordFixture({
          sessionId: 'session-relay',
          provider: 'codex',
          location: {
            workspaceId: folderWorkspaceKey('fw-relay'),
            workspaceKind: 'folder'
          }
        })
      ],
      [
        'session-plain',
        agentSessionRecordFixture({
          sessionId: 'session-plain',
          provider: 'codex',
          location: {
            workspaceId: folderWorkspaceKey('fw-plain'),
            workspaceKind: 'folder'
          }
        })
      ]
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow StructuredAgentSessionHost stub for session lookup.
    const host = {
      deps: {
        store: {
          getRecord: (id: string) => records.get(id) ?? null,
          getConversation: (id: string) => records.get(id) ?? null,
          listConversations: () => [...records.values()]
        }
      }
    } as unknown as StructuredAgentSessionHost
    const updates: string[] = []
    const bots = {
      enabled: () => true,
      list: () => [relayBot, plainBot],
      update: async (botId: string) => {
        updates.push(botId)
        return botId === relayBot.id ? relayBot : plainBot
      }
    }

    const handledRelay = await keepSessionPicksOnBot(
      bots,
      {
        type: 'apply-picks',
        agent: 'codex',
        sessionId: 'session-relay',
        picks: [{ modelId: 'model-temp', optionId: 'model', value: 'model-temp' }]
      },
      host,
      () => 1
    )
    expect(handledRelay).toBe(true)
    expect(updates).toEqual([])

    const handledPlain = await keepSessionPicksOnBot(
      bots,
      {
        type: 'apply-picks',
        agent: 'codex',
        sessionId: 'session-plain',
        picks: [{ modelId: 'model-temp', optionId: 'model', value: 'model-temp' }]
      },
      host,
      () => 1
    )
    expect(handledPlain).toBe(true)
    expect(updates).toEqual(['bot-plain'])
  })
})
