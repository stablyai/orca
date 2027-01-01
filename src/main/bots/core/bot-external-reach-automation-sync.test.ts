import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { Automation } from '#shared/automations/automation-definition'
import { resolveBotPermissionMode } from '../bot-permission-mode'
import { BotController } from './bot-controller'
import { makeTestBot } from './bot.test-fixture'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { RuntimeAutomationController } from '../../runtime/integrations/automations/runtime-automation-controller'
import {
  createAutomation,
  updateAutomation
} from '../../persistence/scheduling-automations/automation-definition-operations'
import { updateAutomations } from '../../persistence/scheduling-automations/automation-definition-update'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'

describe('host external-reach automation sync, permission ceilings, and retry recovery', () => {
  it('reconciles external reach after RuntimeAutomationController.updateMany batch-disables the last external automation', async () => {
    const optedIn = makeTestBot({
      id: 'bot-1',
      agent: 'claude',
      permissionMode: 'full-access',
      allowExternalFullAccess: true
    })
    const state: PersistedState = {
      ...getDefaultPersistedState('/tmp'),
      bots: [optedIn],
      automations: []
    }
    const ops = {
      state,
      storageAuthority: 'desktop' as const,
      flush: () => {},
      recordCreated: () => {}
    }
    const externalAuto: Automation = createAutomation(ops, {
      name: 'Mail watch',
      prompt: 'Read mail',
      agentId: 'claude',
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' },
      on: [{ id: 'gmail-1', source: 'gmail', event: 'new_email' }],
      projectId: '',
      workspaceMode: 'existing',
      workspaceId: 'folder:bot-1',
      timezone: 'UTC',
      rrule: 'FREQ=DAILY',
      dtstart: 1
    })
    const store = partialRuntimeStore({
      getSettings: () => ({ agentPermissionDefault: 'full-access' }),
      getBots: () => state.bots ?? [],
      getBotsIncludingPending: () => state.bots ?? [],
      saveBot: (...bots: Bot[]) => {
        state.bots = (state.bots ?? []).map(
          (entry) => bots.find((candidate) => candidate.id === entry.id) ?? entry
        )
      },
      listAutomations: () => state.automations ?? [],
      createAutomation: (input, options) => createAutomation(ops, input, options),
      updateAutomation: (id, updates, options) => updateAutomation(ops, id, updates, options),
      updateAutomations: (batch) => updateAutomations(ops, batch),
      flushPendingOrThrowAsync: async () => {},
      getFolderWorkspaces: () => [],
      updateFolderWorkspace: () => null,
      removeBot: () => false,
      getProjectGroups: () => [],
      createProjectGroup: () => {
        throw new Error('unused')
      }
    })
    const botController = new BotController({
      getStore: () => store,
      notifyBotsWritten: vi.fn(),
      createFolderWorkspace: vi.fn(),
      deleteFolderWorkspace: vi.fn(),
      deleteBotAutomations: vi.fn(),
      externalReachContext: (botId) => ({
        hasExternalAutomations: (state.automations ?? []).some(
          (entry) => entry.enabled && entry.bot?.botId === botId && (entry.on?.length ?? 0) > 0
        ),
        imessageConnected: false
      }),
      botsRoot: () => '/nonexistent-bots-root',
      slackIconsRoot: () => '/nonexistent-slack-icons',
      shareRolesFile: () => '/nonexistent-share-roles.json',
      filesystem: {
        ...localBotHomeFilesystem,
        readText: async () => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        }
      }
    })
    const automationController = new RuntimeAutomationController(store, {
      showRepo: async () => {
        throw new Error('unused')
      },
      showManagedWorktree: async () => {
        throw new Error('unused')
      }
    })
    const synced: Promise<unknown>[] = []
    automationController.onBotExternalAutomationChanged = (botId, transition) => {
      synced.push(
        botController.syncExternalReach(
          botId,
          transition === 'gained' ? { gained: 'automation' } : {}
        )
      )
    }

    await automationController.updateMany([{ id: externalAuto.id, updates: { enabled: false } }])
    await Promise.all(synced)

    // Opt-in was cleared when the last external source was batch-paused.
    expect(state.bots?.[0]?.allowExternalFullAccess).toBeUndefined()

    // Attaching a connector later now auto-downgrades to ask.
    const afterConnector = await botController.update('bot-1', { google: true })
    expect(afterConnector.permissionMode).toBe('ask')
  })

  it('rejects automation permissions wider than the bot setting, awaits external-reach downgrade on create, and allows unrelated edits on legacy automations', async () => {
    const askBot = makeTestBot({ id: 'bot-ask', agent: 'claude', permissionMode: 'ask' })
    const privateFullBot = makeTestBot({
      id: 'bot-private',
      agent: 'claude',
      permissionMode: 'full-access',
      google: true
    })
    const cleanPrivateBot = makeTestBot({
      id: 'bot-clean',
      agent: 'claude',
      permissionMode: 'full-access'
    })
    const state: PersistedState = {
      ...getDefaultPersistedState('/tmp'),
      bots: [askBot, privateFullBot, cleanPrivateBot],
      automations: []
    }
    const ops = {
      state,
      storageAuthority: 'desktop' as const,
      flush: () => {},
      recordCreated: () => {}
    }
    // Pre-existing legacy automation saved with full-access on an Ask bot.
    const legacyAuto = createAutomation(ops, {
      name: 'Legacy check',
      prompt: 'Old prompt',
      agentId: 'claude',
      bot: { botId: 'bot-ask', runsIn: 'new', resultsTo: 'chat' },
      launchSetupPatch: { choices: { permissionMode: 'full-access' } },
      projectId: '',
      workspaceMode: 'existing',
      workspaceId: 'folder:bot-ask',
      timezone: 'UTC',
      rrule: 'FREQ=DAILY',
      dtstart: 1
    })
    const store = partialRuntimeStore({
      getSettings: () => ({ agentPermissionDefault: 'full-access' }),
      getBots: () => state.bots ?? [],
      getBotsIncludingPending: () => state.bots ?? [],
      saveBot: (...bots: Bot[]) => {
        state.bots = (state.bots ?? []).map(
          (entry) => bots.find((candidate) => candidate.id === entry.id) ?? entry
        )
      },
      listAutomations: () => state.automations ?? [],
      createAutomation: (input, options) => createAutomation(ops, input, options),
      updateAutomation: (id, updates, options) => updateAutomation(ops, id, updates, options),
      flushPendingOrThrowAsync: async () => {},
      getFolderWorkspaces: () => [],
      updateFolderWorkspace: () => null,
      removeBot: () => false,
      getProjectGroups: () => [],
      createProjectGroup: () => {
        throw new Error('unused')
      }
    })
    const botController = new BotController({
      getStore: () => store,
      notifyBotsWritten: vi.fn(),
      createFolderWorkspace: vi.fn(),
      deleteFolderWorkspace: vi.fn(),
      deleteBotAutomations: vi.fn(),
      externalReachContext: (botId) => ({
        hasExternalAutomations: (state.automations ?? []).some(
          (entry) => entry.enabled && entry.bot?.botId === botId && (entry.on?.length ?? 0) > 0
        ),
        imessageConnected: false
      }),
      botsRoot: () => '/nonexistent-bots-root',
      slackIconsRoot: () => '/nonexistent-slack-icons',
      shareRolesFile: () => '/nonexistent-share-roles.json',
      filesystem: {
        ...localBotHomeFilesystem,
        readText: async () => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        }
      }
    })
    const automationController = new RuntimeAutomationController(store, {
      showRepo: async () => {
        throw new Error('unused')
      },
      showManagedWorktree: async () => {
        throw new Error('unused')
      }
    })
    automationController.webhooks.set({
      advertised: () => true,
      signedOut: () => false,
      settle: async ({ next }) => ({ on: [...next], operationId: undefined }),
      saved: () => {},
      abandoned: () => {}
    })
    automationController.onBotExternalAutomationChanged = async (botId, transition) => {
      await botController.syncExternalReach(
        botId,
        transition === 'gained' ? { gained: 'automation' } : {}
      )
    }

    // Ask patch on an Ask bot succeeds and launches in Ask.
    const askAuto = await automationController.create({
      name: 'Safe check',
      prompt: 'Check status',
      agentId: 'claude',
      bot: { botId: 'bot-ask', runsIn: 'new', resultsTo: 'chat' },
      launchSetupPatch: { choices: { permissionMode: 'ask' } },
      rrule: 'FREQ=DAILY',
      dtstart: 1
    })
    expect(
      resolveBotPermissionMode({ agentPermissionDefault: 'full-access' }, askBot, {
        explicitPermissionMode: askAuto.launchPreferences?.permissionMode
      })
    ).toBe('ask')

    // Full-access patch on an Ask bot is unconditionally rejected at create and update time.
    await expect(
      automationController.create({
        name: 'Escalation attempt',
        prompt: 'Run shell',
        agentId: 'claude',
        bot: { botId: 'bot-ask', runsIn: 'new', resultsTo: 'chat' },
        launchSetupPatch: { choices: { permissionMode: 'full-access' } },
        rrule: 'FREQ=DAILY',
        dtstart: 1
      })
    ).rejects.toThrow(/wider than its bot/i)

    await expect(
      automationController.update(askAuto.id, {
        launchSetupPatch: { choices: { permissionMode: 'full-access' } }
      })
    ).rejects.toThrow(/wider than its bot/i)

    // Creating an external-input automation with full-access on a private Full-access bot is rejected
    // because adding external reach auto-downgrades that bot to ask.
    await expect(
      automationController.create({
        name: 'Webhook escalation',
        prompt: 'Read hook',
        agentId: 'claude',
        bot: { botId: 'bot-clean', runsIn: 'new', resultsTo: 'chat' },
        on: [{ id: 'wh-wh_0000000000000001', source: 'webhook', event: 'call', rev: 1 }],
        launchSetupPatch: { choices: { permissionMode: 'full-access' } },
        rrule: 'FREQ=DAILY',
        dtstart: 1
      })
    ).rejects.toThrow(/wider than its bot/i)

    // Creating an external-input automation without a wider patch awaits syncExternalReach so the bot
    // is already downgraded to ask before create() resolves.
    await automationController.create({
      name: 'Mail watch',
      prompt: 'Read mail',
      agentId: 'claude',
      bot: { botId: 'bot-clean', runsIn: 'new', resultsTo: 'chat' },
      on: [{ id: 'wh-wh_0000000000000002', source: 'webhook', event: 'call', rev: 1 }],
      rrule: 'FREQ=DAILY',
      dtstart: 1
    })
    const downgradedCleanBot = state.bots?.find((entry) => entry.id === 'bot-clean')
    expect(downgradedCleanBot?.permissionMode).toBe('ask')

    // Unrelated edit (prompt) on a legacy automation with stale full-access on an Ask bot succeeds,
    // while launch still clamps it to ask.
    const editedLegacy = await automationController.update(legacyAuto.id, {
      prompt: 'Updated prompt'
    })
    expect(editedLegacy.prompt).toBe('Updated prompt')
    expect(
      resolveBotPermissionMode({ agentPermissionDefault: 'full-access' }, askBot, {
        explicitPermissionMode: editedLegacy.launchPreferences?.permissionMode
      })
    ).toBe('ask')

    // Cross-agent agentSetup on an Ask bot cannot widen to full-access or pick a no-approval agent.
    await expect(
      automationController.create({
        name: 'Cross-agent escalation',
        prompt: 'Run shell',
        agentId: 'codex',
        bot: {
          botId: 'bot-ask',
          runsIn: 'new',
          resultsTo: 'chat',
          agentSetup: { agent: 'codex' }
        },
        launchSetupPatch: { choices: { permissionMode: 'full-access' } },
        rrule: 'FREQ=DAILY',
        dtstart: 1
      })
    ).rejects.toThrow(/wider than its bot/i)
    await expect(
      automationController.create({
        name: 'No-approval cross-agent',
        prompt: 'Run shell',
        agentId: 'pi',
        bot: {
          botId: 'bot-ask',
          runsIn: 'new',
          resultsTo: 'chat',
          agentSetup: { agent: 'pi' }
        },
        rrule: 'FREQ=DAILY',
        dtstart: 1
      })
    ).rejects.toThrow(/wider than its bot/i)
    expect(
      resolveBotPermissionMode(
        { agentPermissionDefault: 'full-access', agentPermissionOverrides: { claude: 'ask' } },
        { agent: 'codex', permissionMode: undefined },
        { ceilingAgent: 'claude' }
      )
    ).toBe('ask')
  })

  it('preserves pending external-automation downgrade across concurrent bot update during flush (CWE-362) and flush failure + creationKey retry (CWE-841)', async () => {
    const { RuntimeAutomationController } =
      await import('../../runtime/integrations/automations/runtime-automation-controller')
    const { createAutomation, updateAutomation } =
      await import('../../persistence/scheduling-automations/automation-definition-operations')
    const botRace = makeTestBot({ id: 'bot-race', agent: 'claude', permissionMode: 'full-access' })
    const botRetry = makeTestBot({
      id: 'bot-retry',
      agent: 'claude',
      permissionMode: 'full-access'
    })
    const state: PersistedState = {
      ...getDefaultPersistedState('/tmp'),
      bots: [botRace, botRetry],
      automations: []
    }
    const flushGate = Promise.withResolvers<void>()
    let flushMode: 'hold' | 'fail-once' | 'pass' = 'hold'
    const ops = {
      state,
      storageAuthority: 'desktop' as const,
      flush: () => {},
      recordCreated: () => {}
    }
    const store = partialRuntimeStore({
      getSettings: () => ({ agentPermissionDefault: 'full-access' }),
      getBots: () => state.bots ?? [],
      getBotsIncludingPending: () => state.bots ?? [],
      saveBot: (...bots: Bot[]) => {
        state.bots = (state.bots ?? []).map(
          (entry) => bots.find((candidate) => candidate.id === entry.id) ?? entry
        )
      },
      listAutomations: () => state.automations ?? [],
      createAutomation: (input, options) => createAutomation(ops, input, options),
      updateAutomation: (id, updates, options) => updateAutomation(ops, id, updates, options),
      flushPendingOrThrowAsync: async () => {
        if (flushMode === 'hold') {
          await flushGate.promise
        } else if (flushMode === 'fail-once') {
          flushMode = 'pass'
          throw new Error('disk flush failed')
        }
      },
      getFolderWorkspaces: () => [],
      updateFolderWorkspace: () => null,
      removeBot: () => false,
      getProjectGroups: () => [],
      createProjectGroup: () => {
        throw new Error('unused')
      }
    })
    const botController = new BotController({
      getStore: () => store,
      notifyBotsWritten: vi.fn(),
      createFolderWorkspace: vi.fn(),
      deleteFolderWorkspace: vi.fn(),
      deleteBotAutomations: vi.fn(),
      externalReachContext: (botId) => ({
        hasExternalAutomations: (state.automations ?? []).some(
          (entry) => entry.enabled && entry.bot?.botId === botId && (entry.on?.length ?? 0) > 0
        ),
        imessageConnected: false
      }),
      botsRoot: () => '/nonexistent-bots-root',
      slackIconsRoot: () => '/nonexistent-slack-icons',
      shareRolesFile: () => '/nonexistent-share-roles.json',
      filesystem: { ...localBotHomeFilesystem, readText: async () => null }
    })
    const automationController = new RuntimeAutomationController(store, {
      showRepo: async () => {
        throw new Error('unused')
      },
      showManagedWorktree: async () => {
        throw new Error('unused')
      }
    })
    automationController.webhooks.set({
      advertised: () => true,
      signedOut: () => false,
      settle: async ({ next }) => ({ on: [...next], operationId: undefined }),
      saved: () => {},
      abandoned: () => {}
    })
    automationController.onBotExternalAutomationPending = (botId, pending) => {
      botController.setPendingExternalReach(botId, 'automation', pending)
    }
    automationController.onBotExternalAutomationChanged = async (botId, transition) => {
      await botController.syncExternalReach(
        botId,
        transition === 'gained' ? { gained: 'automation' } : {}
      )
    }

    // CWE-362: concurrent bot update runs while create flush is held.
    const creating = automationController.create({
      name: 'Race hook',
      prompt: 'Read hook',
      agentId: 'claude',
      bot: { botId: 'bot-race', runsIn: 'new', resultsTo: 'chat' },
      on: [{ id: 'wh-wh_0000000000000011', source: 'webhook', event: 'call', rev: 1 }],
      rrule: 'FREQ=DAILY',
      dtstart: 1
    })
    await vi.waitFor(() => expect(state.automations?.length).toBe(1))
    await botController.update('bot-race', { name: 'Renamed During Flush' })
    flushGate.resolve()
    await creating
    const racedBot = state.bots?.find((entry) => entry.id === 'bot-race')
    expect(racedBot?.permissionMode).toBe('ask')
    expect(racedBot?.externalReachAutoDowngradeNotice?.reason).toBe('automation')

    // CWE-841: first flush rejects leaving automation in memory; idempotent creationKey retry still downgrades.
    flushMode = 'fail-once'
    const retryInput = {
      creationKey: 'ext-retry-key',
      name: 'Retry hook',
      prompt: 'Read hook',
      agentId: 'claude' as const,
      bot: { botId: 'bot-retry', runsIn: 'new' as const, resultsTo: 'chat' as const },
      on: [
        { id: 'wh-wh_0000000000000012', source: 'webhook' as const, event: 'call' as const, rev: 1 }
      ],
      rrule: 'FREQ=DAILY',
      dtstart: 1
    }
    await expect(automationController.create(retryInput)).rejects.toThrow('disk flush failed')
    await automationController.create(retryInput)
    const retriedBot = state.bots?.find((entry) => entry.id === 'bot-retry')
    expect(retriedBot?.permissionMode).toBe('ask')
    expect(retriedBot?.externalReachAutoDowngradeNotice?.reason).toBe('automation')
  })

  it('reconciles external reach if delete fails after removing automations (CWE-613) and retries failed auto-downgrade Home syncs (CWE-693)', async () => {
    // CWE-613: delete fails after deleteBotAutomations removes the last external automation -> clears opt-in.
    let saved = makeTestBot({
      id: 'bot-del',
      agent: 'claude',
      permissionMode: 'full-access',
      allowExternalFullAccess: true
    })
    let hasExternalAuto = true
    const delStore = partialRuntimeStore({
      getSettings: () => ({ agentPermissionDefault: 'full-access' }),
      getBots: () => [saved],
      getBotsIncludingPending: () => [saved],
      saveBot: (...bots: Bot[]) => {
        const next = bots.find((entry) => entry.id === saved.id)
        if (next) {
          saved = next
        }
      },
      removeBot: () => false,
      getProjectGroups: () => [],
      createProjectGroup: () => {
        throw new Error('unused')
      },
      getFolderWorkspaces: () => [],
      updateFolderWorkspace: () => null,
      flushPendingOrThrowAsync: async () => {}
    })
    const delController = new BotController({
      getStore: () => delStore,
      notifyBotsWritten: vi.fn(),
      createFolderWorkspace: vi.fn(),
      deleteFolderWorkspace: vi.fn(),
      deleteBotAutomations: async () => {
        hasExternalAuto = false
      },
      leaveBotGroups: async () => {
        throw new Error('group leave failed')
      },
      externalReachContext: () => ({
        hasExternalAutomations: hasExternalAuto,
        imessageConnected: false
      }),
      botsRoot: () => '/nonexistent-bots-root',
      slackIconsRoot: () => '/nonexistent-slack-icons',
      shareRolesFile: () => '/nonexistent-share-roles.json',
      filesystem: { ...localBotHomeFilesystem, readText: async () => null }
    })
    await expect(delController.delete({ botId: 'bot-del', deleteFolder: false })).rejects.toThrow(
      'group leave failed'
    )
    expect(saved.allowExternalFullAccess).toBeUndefined()
    const afterReconnect = await delController.update('bot-del', { google: true })
    expect(afterReconnect.permissionMode).toBe('ask')

    // CWE-693: failed Home permission sync and unreadable group lookups stay pending across restarts.
    const {
      hasPendingBotHomePermissionSync,
      resetPendingBotHomePermissionSyncForTests,
      syncBotHomePermission,
      syncDefaultBotHomePermissions
    } = await import('../workspaces/bot-home-permission-sync')
    const homeRecord = {
      provider: 'claude',
      permissionMode: 'full-access',
      lease: { runtimeFence: 1 }
    }
    const groupSeatRecord = {
      provider: 'claude',
      permissionMode: 'full-access',
      lease: { runtimeFence: 1 }
    }
    let failSetOption = true
    let groupDbReadable = false
    const hostOverride = {
      deps: {
        store: {
          readOnly: false,
          deletedChats: { hasSession: () => false },
          isSessionUnreadable: () => false,
          getRecord: (id: string) =>
            id === 'home-retry' ? homeRecord : id === 'group-seat-1' ? groupSeatRecord : null
        }
      },
      mutations: {
        setOption: async (
          _caller: { callerKey: string },
          params: { envelope: { sessionId: string }; value: string }
        ) => {
          if (failSetOption) {
            return { ok: false as const }
          }
          const rec = params.envelope.sessionId === 'home-retry' ? homeRecord : groupSeatRecord
          rec.permissionMode = params.value
          return { ok: true as const }
        }
      }
    }
    let downgradedBot = makeTestBot({
      id: 'bot-home-retry',
      agent: 'claude',
      permissionMode: 'ask',
      pendingAutoDowngradePermissionSync: true,
      chatSessionId: 'home-retry'
    })
    const readableGroupDb = {
      botGroups: {
        botGroupStorageState: () => 'populated',
        records: {
          readBotGroupsIncludingLegacy: () => [
            {
              folderWorkspaceId: 'group-ws-1',
              members: [
                {
                  botId: downgradedBot.id,
                  sessionId: 'group-seat-1',
                  addedAt: 1
                }
              ]
            }
          ]
        }
      }
    }
    const rt: Parameters<typeof syncBotHomePermission>[0] = {
      parts: {
        bots: {
          records: {
            list: () => [downgradedBot],
            setHomePermissionFollowed: async () => {},
            setPendingAutoDowngradePermissionSync: async (_botId, pending) => {
              const { pendingAutoDowngradePermissionSync: _prev, ...rest } = downgradedBot
              downgradedBot = pending ? { ...rest, pendingAutoDowngradePermissionSync: true } : rest
            }
          }
        },
        host: {
          requireStore: () => ({ getSettings: () => ({ agentPermissionDefault: 'full-access' }) })
        },
        orchestration: {
          getExistingOrchestrationDbForReceipts: () => {
            if (!groupDbReadable) {
              throw new Error('group db locked')
            }
            return readableGroupDb
          }
        },
        chatHost: { ensureStructuredAgentSessionHost: async () => undefined }
      }
    }
    // 1. Home write fails -> remains pending in memory and persisted on bot.
    await syncBotHomePermission(rt, downgradedBot.id, { retryOnFailure: true, hostOverride })
    expect(homeRecord.permissionMode).toBe('full-access')
    expect(hasPendingBotHomePermissionSync(downgradedBot.id)).toBe(true)
    expect(downgradedBot.pendingAutoDowngradePermissionSync).toBe(true)

    // 2. Home write succeeds while group lookup is unreadable -> MUST stay pending (not cleared!).
    failSetOption = false
    await syncBotHomePermission(rt, downgradedBot.id, { retryOnFailure: true, hostOverride })
    expect(homeRecord.permissionMode).toBe('ask')
    expect(groupSeatRecord.permissionMode).toBe('full-access')
    expect(hasPendingBotHomePermissionSync(downgradedBot.id)).toBe(true)
    expect(downgradedBot.pendingAutoDowngradePermissionSync).toBe(true)

    // 3. Simulate process restart (wipe in-memory pending set) -> startup default pass reconstructs
    //    pending work from persisted pendingAutoDowngradePermissionSync, narrows group seat, and clears it.
    resetPendingBotHomePermissionSyncForTests()
    expect(hasPendingBotHomePermissionSync(downgradedBot.id)).toBe(false)
    groupDbReadable = true
    await syncDefaultBotHomePermissions(rt, { hostOverride })
    expect(groupSeatRecord.permissionMode).toBe('ask')
    expect(hasPendingBotHomePermissionSync(downgradedBot.id)).toBe(false)
    expect(downgradedBot.pendingAutoDowngradePermissionSync).toBeUndefined()
  })

  it('preserves pending external-reach loss across flush failures and retries in update and updateMany (CWE-863)', async () => {
    for (const mode of ['update', 'updateMany'] as const) {
      const botId = `bot-loss-${mode}`
      const state: PersistedState = {
        ...getDefaultPersistedState('/tmp'),
        settings: {
          ...getDefaultPersistedState('/tmp').settings,
          agentPermissionDefault: 'full-access'
        },
        bots: [
          makeTestBot({
            id: botId,
            agent: 'claude',
            permissionMode: 'full-access',
            allowExternalFullAccess: true
          })
        ],
        automations: []
      }
      const ops = {
        state,
        storageAuthority: 'desktop' as const,
        flush: () => {},
        recordCreated: () => {}
      }
      const existingAuto = createAutomation(ops, {
        name: 'Watch mail',
        prompt: 'Read mail',
        agentId: 'claude',
        bot: { botId, runsIn: 'new', resultsTo: 'chat' },
        on: [{ id: 'gmail-1', source: 'gmail', event: 'new_email' }],
        projectId: '',
        workspaceMode: 'existing',
        workspaceId: 'folder:bot-ws-1',
        timezone: 'UTC',
        rrule: 'FREQ=DAILY',
        dtstart: 1
      })
      let failNextFlush = true
      const store = partialRuntimeStore({
        getSettings: () => state.settings,
        getBots: () => state.bots ?? [],
        getBotsIncludingPending: () => state.bots ?? [],
        saveBot: (...bots: Bot[]) => {
          for (const next of bots) {
            state.bots = (state.bots ?? []).map((entry) => (entry.id === next.id ? next : entry))
          }
        },
        removeBot: () => false,
        getProjectGroups: () => [],
        createProjectGroup: () => {
          throw new Error('unused')
        },
        getFolderWorkspaces: () => [],
        updateFolderWorkspace: () => null,
        listAutomations: () => state.automations ?? [],
        updateAutomation: (id, updates, options) => updateAutomation(ops, id, updates, options),
        updateAutomations: (entries) => updateAutomations(ops, entries),
        flushPendingOrThrowAsync: async () => {
          if (failNextFlush) {
            failNextFlush = false
            throw new Error('disk flush failed')
          }
        }
      })
      const botController = new BotController({
        getStore: () => store,
        notifyBotsWritten: vi.fn(),
        createFolderWorkspace: vi.fn(),
        deleteFolderWorkspace: vi.fn(),
        deleteBotAutomations: vi.fn(),
        externalReachContext: (id) => ({
          hasExternalAutomations: (state.automations ?? []).some(
            (entry) => entry.enabled && entry.bot?.botId === id && (entry.on?.length ?? 0) > 0
          ),
          imessageConnected: false
        }),
        botsRoot: () => '/nonexistent-bots-root',
        slackIconsRoot: () => '/nonexistent-slack-icons',
        shareRolesFile: () => '/nonexistent-share-roles.json',
        filesystem: { ...localBotHomeFilesystem, readText: async () => null }
      })
      const automationController = new RuntimeAutomationController(store, {
        showRepo: async () => {
          throw new Error('unused')
        },
        showManagedWorktree: async () => {
          throw new Error('unused')
        }
      })
      automationController.onBotExternalAutomationPending = (id, pending) => {
        botController.setPendingExternalReach(id, 'automation', pending)
      }
      automationController.onBotExternalAutomationChanged = async (id, transition) => {
        await botController.syncExternalReach(
          id,
          transition === 'gained' ? { gained: 'automation' } : {}
        )
      }

      const disable = () =>
        mode === 'update'
          ? automationController.update(existingAuto.id, { enabled: false })
          : automationController.updateMany([{ id: existingAuto.id, updates: { enabled: false } }])

      // First disable mutates in-memory store then fails on flush.
      await expect(disable()).rejects.toThrow('disk flush failed')
      expect(state.bots?.find((entry) => entry.id === botId)?.allowExternalFullAccess).toBe(true)

      // Retry succeeds and MUST still emit 'lost' to clear allowExternalFullAccess.
      await disable()
      expect(
        state.bots?.find((entry) => entry.id === botId)?.allowExternalFullAccess
      ).toBeUndefined()

      // Later attaching a connector auto-downgrades to ask instead of inheriting expired consent.
      const afterAttach = await botController.update(botId, { google: true })
      expect(afterAttach.permissionMode).toBe('ask')
      expect(afterAttach.externalReachAutoDowngradeNotice?.reason).toBe('connector')
    }
  })
})
