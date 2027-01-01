import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { resolveBotPermissionMode } from '../bot-permission-mode'
import { BotController } from './bot-controller'
import { makeTestBot } from './bot.test-fixture'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'

function createHarness(
  initialBot: Bot,
  agentPermissionDefault: 'full-access' | 'ask' = 'full-access',
  extraSettings: Partial<Pick<GlobalSettings, 'customAcpAgents'>> = {}
) {
  let saved = initialBot
  let hasExternalAutomations = false
  let imessageConnected = false
  const permissionChanged = vi.fn()
  const store = partialRuntimeStore({
    getSettings: () => ({ agentPermissionDefault, ...extraSettings }),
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
  const controller = new BotController({
    getStore: () => store,
    notifyBotsWritten: vi.fn(),
    createFolderWorkspace: vi.fn(),
    deleteFolderWorkspace: vi.fn(),
    deleteBotAutomations: vi.fn(),
    botPermissionChanged: permissionChanged,
    externalReachContext: () => ({ hasExternalAutomations, imessageConnected }),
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
  return {
    controller,
    store,
    permissionChanged,
    bot: () => saved,
    setExternalAutomations: (value: boolean) => {
      hasExternalAutomations = value
    },
    setIMessageConnected: (value: boolean) => {
      imessageConnected = value
    }
  }
}

describe('host BotController external-reach auto-downgrade enforcement', () => {
  it('auto-downgrades on first external connector attach, persists one-time notice, and supports dismiss + explicit opt-in', async () => {
    const { permissionMode: _unpinned, ...base } = makeTestBot({ id: 'bot-1', agent: 'claude' })
    const h = createHarness(base, 'full-access')

    // Attaching Google on a Full-access bot auto-downgrades to ask with one-time notice.
    const connected = await h.controller.update('bot-1', { google: true })
    expect(connected.permissionMode).toBe('ask')
    expect(connected.allowExternalFullAccess).toBeUndefined()
    expect(connected.externalReachAutoDowngradeNotice).toMatchObject({
      previousMode: 'full-access',
      reason: 'connector'
    })
    expect(h.permissionChanged).toHaveBeenCalledTimes(1)

    // Dismissing the notice clears it without altering permissionMode.
    const dismissed = await h.controller.update('bot-1', {
      dismissExternalReachAutoDowngradeNotice: true
    })
    expect(dismissed.permissionMode).toBe('ask')
    expect(dismissed.externalReachAutoDowngradeNotice).toBeUndefined()

    // Explicitly opting back into Full access sets allowExternalFullAccess and survives adding GitHub.
    const optedIn = await h.controller.update('bot-1', { permissionMode: 'full-access' })
    expect(optedIn.permissionMode).toBe('full-access')
    expect(optedIn.allowExternalFullAccess).toBe(true)

    const secondConnector = await h.controller.update('bot-1', { github: {} })
    expect(secondConnector.permissionMode).toBe('full-access')
    expect(secondConnector.allowExternalFullAccess).toBe(true)

    // Removing all connectors resets the opt-in; attaching Slack later auto-downgrades again.
    const stripped = await h.controller.update('bot-1', { google: false, github: null })
    expect(stripped.permissionMode).toBe('full-access')
    expect(stripped.allowExternalFullAccess).toBeUndefined()

    const reattached = await h.controller.update('bot-1', {
      slackApps: [{ appId: 'A1', teamId: 'T1' }]
    })
    expect(reattached.permissionMode).toBe('ask')
    expect(reattached.externalReachAutoDowngradeNotice?.reason).toBe('connector')
  })

  it('auto-downgrades when an external-input automation or iMessage attaches via syncExternalReach', async () => {
    const base = makeTestBot({ id: 'bot-1', agent: 'codex', permissionMode: 'full-access' })
    const h = createHarness(base, 'ask')

    h.setExternalAutomations(true)
    const afterAutomation = await h.controller.syncExternalReach('bot-1', { gained: 'automation' })
    expect(afterAutomation?.permissionMode).toBe('ask')
    expect(afterAutomation?.externalReachAutoDowngradeNotice?.reason).toBe('automation')
    expect(h.permissionChanged).toHaveBeenCalledTimes(1)

    // Opt in, then remove automation -> opt-in clears; connecting iMessage auto-downgrades again.
    await h.controller.update('bot-1', { permissionMode: 'full-access' })
    expect(h.bot().allowExternalFullAccess).toBe(true)

    h.setExternalAutomations(false)
    await h.controller.syncExternalReach('bot-1', {})
    expect(h.bot().allowExternalFullAccess).toBeUndefined()

    h.setIMessageConnected(true)
    const afterIMessage = await h.controller.syncExternalReach('bot-1', { gained: 'connector' })
    expect(afterIMessage?.permissionMode).toBe('ask')
    expect(afterIMessage?.externalReachAutoDowngradeNotice?.reason).toBe('connector')
  })

  it('keeps pre-existing Full-access bots unchanged in resolveBotPermissionMode while clamping automation overrides to the bot setting', () => {
    const legacyBot = makeTestBot({
      agent: 'claude',
      permissionMode: 'full-access',
      google: true
    })
    const askBot = makeTestBot({
      agent: 'claude',
      permissionMode: 'ask',
      google: true
    })
    const settings = { agentPermissionDefault: 'full-access' as const }

    // Pre-existing Full-access bot (allowExternalFullAccess undefined) is not silently downgraded on event runs.
    expect(resolveBotPermissionMode(settings, legacyBot)).toBe('full-access')
    expect(resolveBotPermissionMode(settings, legacyBot, { explicitPermissionMode: 'ask' })).toBe(
      'ask'
    )

    // Ask bot clamps any wider saved automation permission mode down to ask.
    expect(resolveBotPermissionMode(settings, askBot)).toBe('ask')
    expect(
      resolveBotPermissionMode(settings, askBot, { explicitPermissionMode: 'full-access' })
    ).toBe('ask')
  })

  it('auto-downgrades custom ACP bots with declared Ask and Full access modes in create, update, and syncExternalReach', async () => {
    const customAcp: CustomAcpAgentConfig = {
      id: 'my-acp',
      name: 'My ACP',
      command: 'my-acp',
      args: [],
      permissionModes: { ask: 'ask', 'full-access': 'yolo' }
    }
    const { permissionMode: _unpinned, ...unpinnedCustom } = makeTestBot({
      id: 'bot-1',
      agent: 'my-acp'
    })
    const h1 = createHarness(unpinnedCustom, 'full-access', { customAcpAgents: [customAcp] })
    const afterGoogle = await h1.controller.update('bot-1', { google: true })
    expect(afterGoogle.permissionMode).toBe('ask')
    expect(afterGoogle.externalReachAutoDowngradeNotice?.reason).toBe('connector')

    const pinnedCustom = makeTestBot({
      id: 'bot-1',
      agent: 'my-acp',
      permissionMode: 'full-access'
    })
    const h2 = createHarness(pinnedCustom, 'ask', { customAcpAgents: [customAcp] })
    h2.setExternalAutomations(true)
    const afterAutomation = await h2.controller.syncExternalReach('bot-1', {
      gained: 'automation'
    })
    expect(afterAutomation?.permissionMode).toBe('ask')
    expect(afterAutomation?.externalReachAutoDowngradeNotice?.reason).toBe('automation')

    // Newly created custom ACP bot stays unpinned while private via makeBot, then downgrades on attach.
    const savedBots: Bot[] = []
    const botsGroup = {
      id: 'pg-bots',
      name: 'Bots',
      parentPath: '/nonexistent-bots-root',
      parentGroupId: null,
      createdFrom: 'manual' as const,
      tabOrder: 0,
      isCollapsed: false,
      color: null,
      createdAt: 1,
      updatedAt: 1
    }
    const createStore = partialRuntimeStore({
      getSettings: () => ({ agentPermissionDefault: 'full-access', customAcpAgents: [customAcp] }),
      getBots: () => savedBots,
      getBotsIncludingPending: () => savedBots,
      saveBot: (...bots: Bot[]) => {
        for (const bot of bots) {
          const idx = savedBots.findIndex((entry) => entry.id === bot.id)
          if (idx !== -1) {
            savedBots[idx] = bot
          } else {
            savedBots.push(bot)
          }
        }
      },
      removeBot: () => false,
      getProjectGroups: () => [botsGroup],
      createProjectGroup: () => botsGroup,
      getFolderWorkspaces: () => [],
      updateFolderWorkspace: () => null,
      flushPendingOrThrowAsync: async () => {}
    })
    const createController = new BotController({
      getStore: () => createStore,
      notifyBotsWritten: vi.fn(),
      createFolderWorkspace: async ({ name, folderPath, projectGroupId }) => ({
        id: 'fw-new',
        name,
        folderPath,
        projectGroupId,
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 1,
        createdAt: 1,
        updatedAt: 1
      }),
      deleteFolderWorkspace: vi.fn(),
      deleteBotAutomations: vi.fn(),
      botsRoot: () => '/nonexistent-bots-root',
      slackIconsRoot: () => '/nonexistent-slack-icons',
      shareRolesFile: () => '/nonexistent-share-roles.json',
      filesystem: {
        ...localBotHomeFilesystem,
        reserveDirectory: async () => true,
        makeDirectory: async () => {},
        writeText: async () => true,
        readText: async () => null,
        fileMissing: async () => true
      }
    })
    const createdCustom = await createController.create({
      name: 'Custom External Bot',
      agent: 'my-acp'
    })
    expect(createdCustom.permissionMode).toBeUndefined()
    const attachedCustom = await createController.update(createdCustom.id, { google: true })
    expect(attachedCustom.permissionMode).toBe('ask')
    expect(attachedCustom.externalReachAutoDowngradeNotice?.reason).toBe('connector')
  })

  it('still downgrades when two external sources attach while an earlier controller operation holds the queue, without downgrading legacy external bots', async () => {
    const base = makeTestBot({ id: 'bot-1', agent: 'codex', permissionMode: 'full-access' })
    const h = createHarness(base, 'full-access')

    // Hold the controller queue with an unrelated update that yields before finishing.
    const gate = Promise.withResolvers<void>()
    let savedCopy = base
    const queuedController = new BotController({
      getStore: () =>
        partialRuntimeStore({
          getSettings: () => ({ agentPermissionDefault: 'full-access' }),
          getBots: () => [savedCopy],
          getBotsIncludingPending: () => [savedCopy],
          saveBot: (...bots: Bot[]) => {
            const next = bots.find((entry) => entry.id === savedCopy.id)
            if (next) {
              savedCopy = next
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
        }),
      notifyBotsWritten: vi.fn(),
      createFolderWorkspace: vi.fn(),
      deleteFolderWorkspace: vi.fn(),
      deleteBotAutomations: vi.fn(),
      botPermissionChanged: h.permissionChanged,
      externalReachContext: () => ({
        hasExternalAutomations: autoActive,
        imessageConnected: imessageActive
      }),
      botsRoot: () => '/nonexistent-bots-root',
      slackIconsRoot: () => '/nonexistent-slack-icons',
      shareRolesFile: () => '/nonexistent-share-roles.json',
      filesystem: {
        ...localBotHomeFilesystem,
        readText: async () => {
          await gate.promise
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        }
      }
    })
    let autoActive = false
    let imessageActive = false

    const blocker = queuedController.update('bot-1', { name: 'Renamed' })
    autoActive = true
    const sync1 = queuedController.syncExternalReach('bot-1', { gained: 'automation' })
    imessageActive = true
    const sync2 = queuedController.syncExternalReach('bot-1', { gained: 'connector' })
    gate.resolve()
    await Promise.all([blocker, sync1, sync2])

    expect(savedCopy.permissionMode).toBe('ask')
    expect(savedCopy.externalReachAutoDowngradeNotice).toBeDefined()

    // Control: a legacy bot that already had an external automation before startup is NOT downgraded when iMessage connects.
    const legacy = makeTestBot({ id: 'bot-legacy', agent: 'codex', permissionMode: 'full-access' })
    const hLegacy = createHarness(legacy, 'full-access')
    hLegacy.setExternalAutomations(true)
    hLegacy.setIMessageConnected(true)
    const afterIMessage = await hLegacy.controller.syncExternalReach('bot-legacy', {
      gained: 'connector'
    })
    expect(afterIMessage?.permissionMode).toBe('full-access')
  })

  it('keeps sync pending for unreadable Home chats and group seats (ignoring deleted ones) and preserves pending sync when external reach is removed', async () => {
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
    let homeUnreadable = true
    let groupSeatUnreadable = true
    const deletedIds = new Set(['deleted-seat'])
    const hostOverride = {
      deps: {
        store: {
          readOnly: false,
          deletedChats: { hasSession: (id: string) => deletedIds.has(id) },
          isSessionUnreadable: (id: string) =>
            (id === 'home-unreadable' && homeUnreadable) ||
            (id === 'group-seat-unreadable' && groupSeatUnreadable),
          getRecord: (id: string) =>
            id === 'home-unreadable'
              ? homeRecord
              : id === 'group-seat-unreadable'
                ? groupSeatRecord
                : null
        }
      },
      mutations: {
        setOption: async (
          _caller: { callerKey: string },
          params: { envelope: { sessionId: string }; value: string }
        ) => {
          const rec = params.envelope.sessionId === 'home-unreadable' ? homeRecord : groupSeatRecord
          rec.permissionMode = params.value
          return { ok: true as const }
        }
      }
    }
    const h = createHarness(
      makeTestBot({
        id: 'bot-unreadable',
        agent: 'claude',
        permissionMode: 'full-access',
        chatSessionId: 'home-unreadable'
      })
    )
    const downgraded = await h.controller.update('bot-unreadable', { google: true })
    expect(downgraded.permissionMode).toBe('ask')
    expect(downgraded.pendingAutoDowngradePermissionSync).toBe(true)

    const readableGroupDb = {
      botGroups: {
        botGroupStorageState: () => 'populated',
        records: {
          readBotGroupsIncludingLegacy: () => [
            {
              folderWorkspaceId: 'group-ws-1',
              members: [
                { botId: 'bot-unreadable', sessionId: 'group-seat-unreadable', addedAt: 1 },
                { botId: 'bot-unreadable', sessionId: 'deleted-seat', addedAt: 1 }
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
            list: () => [h.bot()],
            setHomePermissionFollowed: async () => {},
            setPendingAutoDowngradePermissionSync: (botId, pending) =>
              h.controller.setPendingAutoDowngradePermissionSync(botId, pending)
          }
        },
        host: {
          requireStore: () => ({ getSettings: () => ({ agentPermissionDefault: 'full-access' }) })
        },
        orchestration: { getExistingOrchestrationDbForReceipts: () => readableGroupDb },
        chatHost: { ensureStructuredAgentSessionHost: async () => undefined }
      }
    }

    // 1. Both Home and group seat unreadable -> sync stays pending even with readable group inventory.
    await syncBotHomePermission(rt, 'bot-unreadable', { retryOnFailure: true, hostOverride })
    expect(homeRecord.permissionMode).toBe('full-access')
    expect(groupSeatRecord.permissionMode).toBe('full-access')
    expect(hasPendingBotHomePermissionSync('bot-unreadable')).toBe(true)
    expect(h.bot().pendingAutoDowngradePermissionSync).toBe(true)

    // 2. Home becomes readable while group seat is still unreadable -> Home narrows, sync STILL stays pending.
    homeUnreadable = false
    await syncBotHomePermission(rt, 'bot-unreadable', { retryOnFailure: true, hostOverride })
    expect(homeRecord.permissionMode).toBe('ask')
    expect(groupSeatRecord.permissionMode).toBe('full-access')
    expect(hasPendingBotHomePermissionSync('bot-unreadable')).toBe(true)
    expect(h.bot().pendingAutoDowngradePermissionSync).toBe(true)

    // 3. Removing external reach preserves pendingAutoDowngradePermissionSync across restart.
    const disconnected = await h.controller.update('bot-unreadable', { google: false })
    expect(disconnected.externalReachAutoDowngradeNotice).toBeUndefined()
    expect(disconnected.pendingAutoDowngradePermissionSync).toBe(true)

    // 4. Restart + group seat becomes readable -> narrows group seat, ignores deleted seat, clears marker.
    resetPendingBotHomePermissionSyncForTests()
    groupSeatUnreadable = false
    await syncDefaultBotHomePermissions(rt, { hostOverride })
    expect(groupSeatRecord.permissionMode).toBe('ask')
    expect(hasPendingBotHomePermissionSync('bot-unreadable')).toBe(false)
    expect(h.bot().pendingAutoDowngradePermissionSync).toBeUndefined()
  })

  it('orders last-source loss before replacement gain and preserves pending loss across syncExternalReach failures', async () => {
    const { RuntimeAutomationController } =
      await import('../../runtime/integrations/automations/runtime-automation-controller')
    const { createAutomation, updateAutomation } =
      await import('../../persistence/scheduling-automations/automation-definition-operations')
    const { getDefaultPersistedState } = await import('#shared/orca-profiles/constants')

    const botId = 'bot-loss-order'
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
    const auto1 = createAutomation(ops, {
      name: 'First watch',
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
    let failSaveBotOnce = false
    const store = partialRuntimeStore({
      getSettings: () => state.settings,
      getBots: () => state.bots ?? [],
      getBotsIncludingPending: () => state.bots ?? [],
      saveBot: (...bots: Bot[]) => {
        if (failSaveBotOnce) {
          failSaveBotOnce = false
          throw new Error('transient bot save failure')
        }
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
      createAutomation: (input, options) => createAutomation(ops, input, options),
      updateAutomation: (id, updates, options) => updateAutomation(ops, id, updates, options),
      flushPendingOrThrowAsync: async () => {}
    })
    let gate = Promise.withResolvers<void>()
    let holdRead = false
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
      filesystem: {
        ...localBotHomeFilesystem,
        readText: async () => {
          if (holdRead) {
            holdRead = false
            await gate.promise
          }
          return null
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
    automationController.onBotExternalAutomationPending = (id, pending) => {
      botController.setPendingExternalReach(id, 'automation', pending)
    }
    // Mirrors runtime-subscriptions.ts: catches failure, returns false instead of acknowledging success.
    automationController.onBotExternalAutomationChanged = async (id, transition) => {
      try {
        await botController.syncExternalReach(
          id,
          transition === 'gained' ? { gained: 'automation' } : { lost: 'automation' }
        )
        return true
      } catch {
        return false
      }
    }

    // Part A: syncExternalReach failure on loss preserves pending loss until retry succeeds.
    failSaveBotOnce = true
    await automationController.update(auto1.id, { enabled: false })
    expect((state.bots ?? []).find((b) => b.id === botId)?.allowExternalFullAccess).toBe(true)
    await automationController.update(auto1.id, { enabled: false })
    expect((state.bots ?? []).find((b) => b.id === botId)?.allowExternalFullAccess).toBeUndefined()

    // Part B: Re-enable + opt back into Full access, then disable while BotController queue is held,
    // and create a replacement external automation before the queued loss runs -> must clear old opt-in and downgrade to ask.
    await automationController.update(auto1.id, { enabled: true })
    await botController.update(botId, { permissionMode: 'full-access' })
    expect((state.bots ?? []).find((b) => b.id === botId)?.allowExternalFullAccess).toBe(true)

    gate = Promise.withResolvers<void>()
    holdRead = true
    const blocker = botController.update(botId, { name: 'Holding queue' })
    const disabling = automationController.update(auto1.id, { enabled: false })
    const replacing = automationController.create({
      name: 'Replacement watch',
      prompt: 'Read replacement',
      agentId: 'claude',
      bot: { botId, runsIn: 'new', resultsTo: 'chat' },
      on: [{ id: 'wh-wh_0000000000000099', source: 'webhook', event: 'call', rev: 1 }],
      rrule: 'FREQ=DAILY',
      dtstart: 2
    })
    gate.resolve()
    await Promise.all([blocker, disabling, replacing])

    const finalBot = (state.bots ?? []).find((b) => b.id === botId)
    expect(finalBot?.allowExternalFullAccess).toBeUndefined()
    expect(finalBot?.permissionMode).toBe('ask')
    expect(finalBot?.externalReachAutoDowngradeNotice?.reason).toBe('automation')
  })

  it('records last-source loss before pending delete and updateMany flushes so concurrent replacement clears opt-in and downgrades', async () => {
    const { RuntimeAutomationController } =
      await import('../../runtime/integrations/automations/runtime-automation-controller')
    const { createAutomation, deleteAutomation } =
      await import('../../persistence/scheduling-automations/automation-definition-operations')
    const { updateAutomations } =
      await import('../../persistence/scheduling-automations/automation-definition-update')
    const { getDefaultPersistedState } = await import('#shared/orca-profiles/constants')

    for (const removalKind of ['delete', 'updateMany'] as const) {
      const botId = `bot-flush-race-${removalKind}`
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
      const initialAuto = createAutomation(ops, {
        name: 'Initial watch',
        prompt: 'Watch hook',
        agentId: 'claude',
        bot: { botId, runsIn: 'new', resultsTo: 'chat' },
        on: [{ id: 'wh-wh_0000000000000101', source: 'webhook', event: 'call', rev: 1 }],
        projectId: '',
        workspaceMode: 'existing',
        workspaceId: 'folder:bot-ws-1',
        timezone: 'UTC',
        rrule: 'FREQ=DAILY',
        dtstart: 1
      })
      const removalFlushGate = Promise.withResolvers<void>()
      const removalFlushStarted = Promise.withResolvers<void>()
      let holdNextFlush = false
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
        listAutomationRuns: () => [],
        createAutomation: (input, options) => createAutomation(ops, input, options),
        updateAutomations: (entries) => updateAutomations(ops, entries),
        deleteAutomation: (id, options) => deleteAutomation(ops, id, options),
        flushPendingOrThrowAsync: async () => {
          if (holdNextFlush) {
            holdNextFlush = false
            removalFlushStarted.resolve()
            await removalFlushGate.promise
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
      automationController.webhooks.set({
        advertised: () => true,
        signedOut: () => false,
        settle: async ({ next }) => ({ on: [...next], operationId: undefined }),
        saved: () => {},
        abandoned: () => {}
      })
      automationController.onBotExternalAutomationPending = (id, pending) => {
        botController.setPendingExternalReach(id, 'automation', pending)
      }
      automationController.onBotExternalAutomationChanged = async (id, transition) => {
        await botController.syncExternalReach(
          id,
          transition === 'gained' ? { gained: 'automation' } : { lost: 'automation' }
        )
        return true
      }

      holdNextFlush = true
      const removing =
        removalKind === 'delete'
          ? automationController.delete(initialAuto.id)
          : automationController.updateMany([{ id: initialAuto.id, updates: { enabled: false } }])
      await removalFlushStarted.promise

      // Replacement external automation is created and flushed while the removal flush is still pending.
      await automationController.create({
        name: 'Replacement watch',
        prompt: 'Watch replacement',
        agentId: 'claude',
        bot: { botId, runsIn: 'new', resultsTo: 'chat' },
        on: [{ id: 'wh-wh_0000000000000102', source: 'webhook', event: 'call', rev: 1 }],
        rrule: 'FREQ=DAILY',
        dtstart: 2
      })
      removalFlushGate.resolve()
      await removing

      const updatedBot = (state.bots ?? []).find((entry) => entry.id === botId)
      expect(updatedBot?.allowExternalFullAccess).toBeUndefined()
      expect(updatedBot?.permissionMode).toBe('ask')
      expect(updatedBot?.externalReachAutoDowngradeNotice?.reason).toBe('automation')
    }
  })
})
