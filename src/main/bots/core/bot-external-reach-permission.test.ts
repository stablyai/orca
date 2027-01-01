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

  it('defaults external-input bot runs to ask in resolveBotPermissionMode unless explicitly overridden', () => {
    const legacyBot = makeTestBot({
      agent: 'claude',
      permissionMode: 'full-access',
      google: true
    })
    const optedInBot = makeTestBot({
      agent: 'claude',
      permissionMode: 'full-access',
      allowExternalFullAccess: true,
      google: true
    })
    const settings = { agentPermissionDefault: 'full-access' as const }

    expect(resolveBotPermissionMode(settings, legacyBot, { externalInput: true })).toBe('ask')
    expect(
      resolveBotPermissionMode(settings, legacyBot, {
        externalInput: true,
        explicitPermissionMode: 'full-access',
        explicitPermissionModeOwnerAuthorized: true
      })
    ).toBe('full-access')
    expect(
      resolveBotPermissionMode(settings, legacyBot, {
        externalInput: true,
        explicitPermissionMode: 'full-access'
      })
    ).toBe('ask')
    expect(resolveBotPermissionMode(settings, optedInBot, { externalInput: true })).toBe(
      'full-access'
    )
    expect(resolveBotPermissionMode(settings, legacyBot)).toBe('full-access')
  })

  it('auto-downgrades custom ACP bots with declared Ask and Full access modes in update and syncExternalReach', async () => {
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

  it('bounds agent-created bot automation permissions at create time and at launch while preserving owner-authorized overrides', async () => {
    const askBot = makeTestBot({ id: 'bot-1', agent: 'claude', permissionMode: 'ask' })
    const state: PersistedState = {
      ...getDefaultPersistedState('/tmp'),
      bots: [askBot],
      automations: []
    }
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
      listAutomations: () => state.automations ?? [],
      createAutomation: (input, options) => createAutomation(ops, input, options),
      updateAutomation: (id, updates, options) => updateAutomation(ops, id, updates, options),
      flushPendingOrThrowAsync: async () => {}
    })
    const automationController = new RuntimeAutomationController(store, {
      showRepo: async () => {
        throw new Error('unused')
      },
      showManagedWorktree: async () => {
        throw new Error('unused')
      }
    })

    // Bot-scoped caller (not owner-authorized) with an Ask patch succeeds and launches in Ask.
    const askAuto = await automationController.create({
      name: 'Safe check',
      prompt: 'Check status',
      agentId: 'claude',
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' },
      launchSetupPatch: { choices: { permissionMode: 'ask' } },
      rrule: 'FREQ=DAILY',
      dtstart: 1
    })
    expect(askAuto.bot?.permissionOverrideAuthorized).toBeUndefined()
    expect(
      resolveBotPermissionMode({ agentPermissionDefault: 'full-access' }, askBot, {
        explicitPermissionMode: askAuto.launchPreferences?.permissionMode,
        explicitPermissionModeOwnerAuthorized: askAuto.bot?.permissionOverrideAuthorized === true
      })
    ).toBe('ask')

    // Bot-scoped caller with a Full-access patch is refused at create time.
    await expect(
      automationController.create({
        name: 'Escalation attempt',
        prompt: 'Run shell',
        agentId: 'claude',
        bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' },
        launchSetupPatch: { choices: { permissionMode: 'full-access' } },
        rrule: 'FREQ=DAILY',
        dtstart: 1
      })
    ).rejects.toThrow(/owner/i)

    // Bot-scoped caller updating an existing automation to Full access is also refused.
    await expect(
      automationController.update(askAuto.id, {
        launchSetupPatch: { choices: { permissionMode: 'full-access' } }
      })
    ).rejects.toThrow(/owner/i)

    // Owner-authorized create with Full-access patch succeeds, stamps authorization, and launches in Full access.
    const ownerAuto = await automationController.create({
      name: 'Owner override',
      prompt: 'Run trusted task',
      agentId: 'claude',
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' },
      launchSetupPatch: { choices: { permissionMode: 'full-access' } },
      ownerAuthorizedPermission: true,
      rrule: 'FREQ=DAILY',
      dtstart: 1
    })
    expect(ownerAuto.bot?.permissionOverrideAuthorized).toBe(true)
    expect(
      resolveBotPermissionMode({ agentPermissionDefault: 'full-access' }, askBot, {
        explicitPermissionMode: ownerAuto.launchPreferences?.permissionMode,
        explicitPermissionModeOwnerAuthorized: ownerAuto.bot?.permissionOverrideAuthorized === true
      })
    ).toBe('full-access')
  })
})
