import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import type { Automation } from '#shared/automations/automation-definition'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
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

    // CWE-693: failed Home permission sync on auto-downgrade is tracked and retried on subsequent pass.
    const {
      hasPendingBotHomePermissionSync,
      syncBotHomePermission,
      syncDefaultBotHomePermissions
    } = await import('../workspaces/bot-home-permission-sync')
    const homeRecord = {
      provider: 'claude',
      permissionMode: 'full-access',
      lease: { runtimeFence: 1 }
    }
    let failSetOption = true
    const hostOverride = {
      deps: {
        store: {
          readOnly: false,
          deletedChats: { hasSession: () => false },
          isSessionUnreadable: () => false,
          getRecord: (id: string) => (id === 'home-retry' ? homeRecord : null)
        }
      },
      mutations: {
        setOption: async (_caller: { callerKey: string }, params: { value: string }) => {
          if (failSetOption) {
            return { ok: false as const }
          }
          homeRecord.permissionMode = params.value
          return { ok: true as const }
        }
      }
    }
    const downgradedBot = makeTestBot({
      id: 'bot-home-retry',
      agent: 'claude',
      permissionMode: 'ask',
      chatSessionId: 'home-retry'
    })
    const rt: Parameters<typeof syncBotHomePermission>[0] = {
      parts: {
        bots: {
          records: {
            list: () => [downgradedBot],
            setHomePermissionFollowed: async () => {}
          }
        },
        host: {
          requireStore: () => ({ getSettings: () => ({ agentPermissionDefault: 'full-access' }) })
        },
        orchestration: { getExistingOrchestrationDbForReceipts: () => null },
        chatHost: { ensureStructuredAgentSessionHost: async () => undefined }
      }
    }
    await syncBotHomePermission(rt, downgradedBot.id, { retryOnFailure: true, hostOverride })
    expect(homeRecord.permissionMode).toBe('full-access')
    expect(hasPendingBotHomePermissionSync(downgradedBot.id)).toBe(true)

    failSetOption = false
    await syncDefaultBotHomePermissions(rt, { hostOverride })
    expect(homeRecord.permissionMode).toBe('ask')
    expect(hasPendingBotHomePermissionSync(downgradedBot.id)).toBe(false)
  })
})
